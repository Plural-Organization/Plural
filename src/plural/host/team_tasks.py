"""The agent's way to the tasks of a channel (ADR 0057): finds the channel among those of the
person's organizations and asks the hub as the signed-in account."""

import re
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from itertools import zip_longest
from typing import Final
from urllib.parse import quote, urlencode

from pydantic import BaseModel, ValidationError

from plural.agent.tools.extra.team_tasks import Added, Listed, TaskDraft, TasksUnavailable
from plural.host.hub import HubRefused, HubUnreachable
from plural.host.org_context import Forward
from plural.host.repo import repo_id_from_remote
from plural.protocol.hub import (
    TASK_FILES_MAX,
    Attachment,
    AttachmentUpload,
    Channel,
    ChannelPage,
    OrganizationPage,
    OrgMemberPage,
    TaskShelf,
    TeamTask,
    TeamTaskCreate,
    TeamTaskFileAdd,
    TeamTaskPage,
)

LISTED: Final = 40
SEARCHED: Final = 10
CHANNELS_NAMED: Final = 40
_NUMBER: Final = re.compile(r"[tT#]?(\d{1,9})")


@dataclass(frozen=True, slots=True)
class _Place:
    organization: str
    channel: Channel


def _same(one: str, other: str) -> bool:
    return " ".join(one.split()).casefold() == " ".join(other.split()).casefold()


async def _no_task() -> str | None:
    return None


class HubTasks:
    def __init__(
        self,
        client: Forward,
        repo: Callable[[], Awaitable[str | None]],
        channel: Callable[[], str | None] = lambda: None,
        own: Callable[[], Awaitable[str | None]] = _no_task,
    ) -> None:
        self._client = client
        # The id of the task this session was started for, if it was.
        self._own = own
        # The session's repository, by its remote.
        self._repo = repo
        self._channel = channel

    def follow(self, channel: Callable[[], str | None]) -> None:
        """Where the room is shown, once the host knows; None when it is private."""
        self._channel = channel

    async def create(
        self,
        channel: str | None,
        drafts: Sequence[TaskDraft],
        files: Sequence[Sequence[AttachmentUpload]] = (),
    ) -> Added:
        place = await self._find(channel)
        here = await self._repo()
        # Everything is looked up before the first is sent, so a wrong name adds nothing.
        bodies = [await self._body(place, draft, here) for draft in drafts]
        added: list[TeamTask] = []
        for body, its in zip_longest(bodies, files, fillvalue=()):
            assert isinstance(body, TeamTaskCreate)
            try:
                if its:
                    body = body.model_copy(
                        update={
                            "files": tuple([await self._upload(place.channel.id, f) for f in its])
                        }
                    )
                added.append(await self._add(place.channel.id, body))
            except TasksUnavailable as error:
                if not added:
                    raise
                return Added(place.channel.name, tuple(added), str(error))
        return Added(place.channel.name, tuple(added))

    async def attach(
        self, channel: str | None, task: str | None, files: Sequence[AttachmentUpload]
    ) -> Added:
        wanted = await self._own() if task is None else task.strip()
        if wanted is None:
            raise TasksUnavailable("this session was not started for a task, so say which one")
        if not wanted.startswith("tsk_"):
            place = await self._find(channel)
            wanted = await self._earlier(place.channel.id, wanted)
        path = f"/v1/tasks/{quote(wanted, safe='')}"
        try:
            found = await self._ask("GET", path, TeamTask)
        except HubUnreachable:
            raise TasksUnavailable("the hub did not answer, try again later") from None
        name = await self._channel_name(found)
        if len(found.files) + len(files) > TASK_FILES_MAX:
            raise TasksUnavailable(
                f"a task holds at most {TASK_FILES_MAX} files, and it has {len(found.files)}"
            )
        for done, file in enumerate(files):
            try:
                put = await self._upload(found.channel_id, file)
                data = put.model_dump_json().encode()
                try:
                    found = await self._ask("POST", f"{path}/files", TeamTask, data=data)
                except HubUnreachable:
                    # The answer may be what was lost: the hub takes the same file only once.
                    found = await self._ask("POST", f"{path}/files", TeamTask, data=data)
            except (TasksUnavailable, HubUnreachable) as error:
                problem = str(error) or "the hub did not answer"
                if done == 0:
                    raise TasksUnavailable(problem) from None
                return Added(name, (found,), problem)
        return Added(name, (found,))

    async def _upload(self, channel: str, file: AttachmentUpload) -> TeamTaskFileAdd:
        data = file.model_dump_json(exclude_none=True).encode()
        try:
            made = await self._ask(
                "POST", f"/v1/channels/{channel}/attachments", Attachment, data=data
            )
        except HubUnreachable:
            raise TasksUnavailable("the hub did not take the file, try again later") from None
        return TeamTaskFileAdd(id=made.id, made_by="agent")

    async def _channel_name(self, task: TeamTask) -> str:
        for page in await self._pages(f"/v1/orgs/{task.organization_id}/channels", ChannelPage):
            for channel in page.items:
                if channel.id == task.channel_id:
                    return channel.name
        return task.channel_id

    async def listed(self, channel: str | None, query: str | None) -> Listed:
        place = await self._find(channel)
        if query:
            page = await self._page(place.channel.id, {"q": query, "limit": str(SEARCHED)})
            return Listed(place.channel.name, page.items, page.next_cursor is not None)
        pages = [
            await self._page(place.channel.id, {"list": which, "limit": str(LISTED)})
            for which in ("now", "later")
        ]
        tasks = tuple(task for page in pages for task in page.items)
        return Listed(place.channel.name, tasks, any(page.next_cursor for page in pages))

    async def _find(self, name: str | None) -> _Place:
        """The channel by its name. None or several that fit are told, never guessed between."""
        own = self._channel()
        places = [
            _Place(view.organization.name, channel)
            for orgs in await self._pages("/v1/orgs", OrganizationPage)
            for view in orgs.items
            for page in await self._pages(f"/v1/orgs/{view.organization.id}/channels", ChannelPage)
            for channel in page.items
            if channel.archived_at is None
        ]
        if name is None:
            if own is None:
                raise TasksUnavailable(
                    "this session is not shown in a channel, so say which one. "
                    f"There are: {self._names(places)}"
                )
            found = [place for place in places if place.channel.id == own]
        else:
            wanted = name.strip().lstrip("#")
            found = [
                place
                for place in places
                if place.channel.id == wanted
                or _same(place.channel.name, wanted)
                or _same(f"{place.organization}/{place.channel.name}", wanted.replace("/#", "/"))
            ]
        if len(found) == 1:
            return found[0]
        if not found:
            raise TasksUnavailable(
                f"there is no such channel. Ask the person which one: {self._names(places)}"
            )
        # Two in one organization may have the same name, so here each comes with its id.
        fits = ", ".join(f"{p.organization}/{p.channel.name} ({p.channel.id})" for p in found)
        raise TasksUnavailable(
            f"more than one channel is called that. Ask the person which one: {fits}"
        )

    @staticmethod
    def _names(places: Sequence[_Place]) -> str:
        names = [f"{place.organization}/{place.channel.name}" for place in places]
        more = ", …" if len(names) > CHANNELS_NAMED else ""
        return (", ".join(names[:CHANNELS_NAMED]) or "none yet") + more

    async def _body(self, place: _Place, draft: TaskDraft, here: str | None) -> TeamTaskCreate:
        fields: dict[str, object] = {
            "title": " ".join(draft.title.split()),
            "text": draft.text.strip(),
            "written_by": "agent",
        }
        if (repo := self._repository(place.channel, draft.repository, here)) is not None:
            fields["repo"] = repo
        if draft.now:
            fields["shelf"] = TaskShelf.NOW
        if draft.offer_to is not None:
            fields["offer_to"] = await self._person(place, draft.offer_to)
        if draft.after:
            fields["after"] = tuple(
                [await self._earlier(place.channel.id, name) for name in dict.fromkeys(draft.after)]
            )
        return TeamTaskCreate.model_validate(fields)

    @staticmethod
    def _repository(channel: Channel, name: str | None, here: str | None) -> str | None:
        known = [repo.id for repo in channel.repos]
        if name is None:
            return here if here in known else None
        wanted = name.strip()
        if "://" in wanted or "@" in wanted:
            wanted = repo_id_from_remote(wanted) or wanted
        # "shop-web" and "acme/shop-web" are the end of "github.com/acme/shop-web".
        ending = f"/{wanted.strip('/').removesuffix('.git')}".casefold()
        found = [repo for repo in known if f"/{repo}".casefold().endswith(ending)]
        if len(found) == 1:
            return found[0]
        raise TasksUnavailable(
            f"{name} is not one of the repositories of #{channel.name}, which are: "
            f"{', '.join(known) or 'none; an admin adds them under Goal and repositories'}"
        )

    async def _person(self, place: _Place, name: str) -> str:
        wanted = name.strip().removeprefix("@")
        path = f"/v1/orgs/{place.channel.organization_id}/members"
        found = {
            member.account_id
            for page in await self._pages(path, OrgMemberPage)
            for member in page.items
            if _same(member.name, wanted) or member.account_id == wanted
        }
        if len(found) == 1:
            return found.pop()
        how = "more than one person" if found else "nobody"
        raise TasksUnavailable(f"{how} in {place.organization} is called {name}")

    async def _earlier(self, channel: str, name: str) -> str:
        """The id of a task by its number, which the hub also finds inside other texts."""
        if name.startswith("tsk_"):
            return name
        number = _NUMBER.fullmatch(name.strip())
        if number is not None:
            cursor: str | None = None
            while True:
                query = {"q": f"t{int(number[1])}", "limit": "100"}
                page = await self._page(channel, query | ({"cursor": cursor} if cursor else {}))
                for task in page.items:
                    if task.number == int(number[1]):
                        return task.id
                if (cursor := page.next_cursor) is None:
                    break
        raise TasksUnavailable(f"the channel has no task {name}")

    async def _add(self, channel: str, body: TeamTaskCreate) -> TeamTask:
        data = body.model_dump_json(exclude_unset=True).encode()
        path, key = f"/v1/channels/{channel}/tasks", uuid.uuid4().hex
        try:
            return await self._ask("POST", path, TeamTask, data=data, key=key)
        except HubUnreachable:
            # The answer may be what was lost: with the same key the hub gives it once more.
            try:
                return await self._ask("POST", path, TeamTask, data=data, key=key)
            except HubUnreachable:
                raise TasksUnavailable(
                    "the hub did not answer, so look with task_list if it is there before you "
                    "try again"
                ) from None

    async def _page(self, channel: str, query: dict[str, str]) -> TeamTaskPage:
        try:
            return await self._ask(
                "GET", f"/v1/channels/{channel}/tasks", TeamTaskPage, query=urlencode(query)
            )
        except HubUnreachable:
            raise TasksUnavailable("the hub did not answer, try again later") from None

    async def _pages[T: (OrganizationPage, ChannelPage, OrgMemberPage)](
        self, path: str, answer: type[T]
    ) -> list[T]:
        pages: list[T] = []
        cursor: str | None = None
        while True:
            query = urlencode({"cursor": cursor}) if cursor else ""
            try:
                page = await self._ask("GET", path, answer, query=query)
            except HubUnreachable:
                raise TasksUnavailable("the hub did not answer, try again later") from None
            pages.append(page)
            if (cursor := page.next_cursor) is None:
                return pages

    async def _ask[T: BaseModel](
        self,
        method: str,
        path: str,
        answer: type[T],
        *,
        data: bytes = b"",
        query: str = "",
        key: str | None = None,
    ) -> T:
        try:
            reply = await self._client.forward(method, path, data, query=query, idempotency_key=key)
            return answer.model_validate_json(reply)
        except HubRefused as error:
            if path.endswith("/tasks") and error.status in (404, 405):
                # The channel was just listed, so it is the route that is not there.
                raise TasksUnavailable("this Plural server has no tasks yet") from None
            raise TasksUnavailable(f"the hub refused it: {error}") from None
        except ValidationError:
            raise HubUnreachable("the hub sent an answer this version cannot read") from None
