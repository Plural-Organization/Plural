"""The agent's way to the tasks of a channel (ADR 0057): finds the channel among those of the
person's organizations and asks the hub as the signed-in account."""

import asyncio
import re
import uuid
from collections.abc import Awaitable, Callable, Sequence
from itertools import zip_longest
from typing import Final
from urllib.parse import quote, urlencode

from plural.agent.tools.extra.team_tasks import (
    Added,
    Handed,
    Listed,
    TaskDraft,
    TasksUnavailable,
    Waiting,
)
from plural.daemon import worktrees
from plural.daemon.worktrees import Worktree, WorktreeError
from plural.host.hub import HubUnreachable
from plural.host.org_context import Forward
from plural.host.repo import repo_id_from_remote
from plural.host.team_channels import HubChannels, Place, same
from plural.protocol.hub import (
    TASK_FILES_MAX,
    AttachmentUpload,
    Channel,
    ChannelPage,
    OrgMember,
    OrgMemberPage,
    TaskShelf,
    TaskState,
    TaskVerb,
    TeamTask,
    TeamTaskAction,
    TeamTaskCreate,
    TeamTaskFileAdd,
    TeamTaskInbox,
    TeamTaskLinks,
    TeamTaskPage,
)

LISTED: Final = 40
SEARCHED: Final = 10
PEOPLE_NAMED: Final = 40
_NUMBER: Final = re.compile(r"[tT#]?(\d{1,9})")


async def _no_task() -> str | None:
    return None


class HubTasks(HubChannels):
    def __init__(
        self,
        client: Forward,
        repo: Callable[[], Awaitable[str | None]],
        channel: Callable[[], str | None] = lambda: None,
        own: Callable[[], Awaitable[str | None]] = _no_task,
        worktree: Callable[[], Worktree | None] = lambda: None,
        me: Callable[[], str | None] = lambda: None,
    ) -> None:
        super().__init__(client, channel)
        # The id of the task this session was started for, if it was, and where its work is.
        self._own = own
        self._worktree = worktree
        # The id of the account that is signed in.
        self._me = me
        # The session's repository, by its remote.
        self._repo = repo

    async def create(
        self,
        channel: str | None,
        drafts: Sequence[TaskDraft],
        files: Sequence[Sequence[AttachmentUpload]] = (),
    ) -> Added:
        place = await self.find(channel)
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
        found = await self._task(channel, task)
        path = f"/v1/tasks/{quote(found.id, safe='')}"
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
                    found = await self.ask("POST", f"{path}/files", TeamTask, data=data)
                except HubUnreachable:
                    # The answer may be what was lost: the hub takes the same file only once.
                    found = await self.ask("POST", f"{path}/files", TeamTask, data=data)
            except (TasksUnavailable, HubUnreachable) as error:
                problem = str(error) or "the hub did not answer"
                if done == 0:
                    raise TasksUnavailable(problem) from None
                return Added(name, (found,), problem)
        return Added(name, (found,))

    async def _task(self, channel: str | None, task: str | None) -> TeamTask:
        """The one named, or with none named the one this session was started for."""
        wanted = await self._own() if task is None else task.strip()
        if wanted is None:
            raise TasksUnavailable("this session was not started for a task, so say which one")
        if not wanted.startswith("tsk_"):
            place = await self.find(channel)
            wanted = await self._earlier(place.channel.id, wanted)
        try:
            return await self.ask("GET", f"/v1/tasks/{quote(wanted, safe='')}", TeamTask)
        except HubUnreachable:
            raise TasksUnavailable("the hub did not answer, try again later") from None

    async def _own_work(self, task: str | None) -> Worktree | None:
        """This session's worktree, when `task` means the task it is of."""
        own = await self._own()
        if own is None or (task is not None and task.strip() != own):
            if task is None or own is None or task.strip().startswith("tsk_"):
                return None
            # Named by its number, which may be its own.
            number, mine = _NUMBER.fullmatch(task.strip()), await self._task(None, own)
            if number is None or int(number[1]) != mine.number:
                return None
        held = await asyncio.to_thread(self._worktree)
        return held if held is not None and held.task == own else None

    async def uncommitted(self, task: str | None) -> tuple[str, ...]:
        held = await self._own_work(task)
        if held is None:
            return ()
        try:
            return (await worktrees.outgoing(held)).uncommitted
        except WorktreeError as error:
            raise TasksUnavailable(str(error)) from None

    async def hand_over(
        self,
        channel: str | None,
        task: str | None,
        *,
        to: str | None,
        note: str,
        uncommitted: Sequence[str],
    ) -> Handed:
        held = await self._own_work(task)
        found = await self._task(channel, task if held is None else held.task)
        colleague = None if to is None else await self._member(found.organization_id, to)
        # Before anything is pushed: the hub would refuse it only afterwards.
        me = await asyncio.to_thread(self._me)
        if found.state not in (TaskState.TAKEN, TaskState.REVIEW) or found.taken_by != me:
            raise TasksUnavailable(
                "the person has not taken this task, so it is not theirs to give"
            )
        pushed = False
        action = TeamTaskAction(
            verb=TaskVerb.HAND_OVER,
            to_account=None if colleague is None else colleague.account_id,
            note=note.strip(),
        )
        if held is not None and found.repo is not None:
            title = f"Work in progress: {found.title}"
            try:
                seen = await worktrees.outgoing(held)
                if set(seen.uncommitted) != set(uncommitted):
                    raise TasksUnavailable("the files have changed since the person looked")
                pushed, changed = await worktrees.hand_over(
                    held, found.repo, message=title, files=seen.files
                )
                action = action.model_copy(update={"files": changed})
            except WorktreeError as error:
                raise TasksUnavailable(f"the work was not pushed: {error}") from None
            if pushed and found.branch != held.remote_branch:
                links = TeamTaskLinks(branch=held.remote_branch)
                data = links.model_dump_json(exclude_unset=True).encode()
                await self._once("PATCH", f"/v1/tasks/{found.id}/links", data)
        done = await self._act(found, action)
        name = None if colleague is None else colleague.name
        return Handed(await self._channel_name(done), done, name, pushed)

    async def decline(self, channel: str | None, task: str) -> Added:
        found = await self._task(channel, task)
        done = await self._act(found, TeamTaskAction(verb=TaskVerb.DECLINE))
        return Added(await self._channel_name(done), (done,))

    async def waiting(self) -> tuple[Waiting, ...]:
        try:
            inbox = await self.ask("GET", "/v1/tasks/inbox", TeamTaskInbox)
        except HubUnreachable:
            raise TasksUnavailable("the hub did not answer, try again later") from None
        found: list[Waiting] = []
        for task in inbox.offered:
            handoff = task.handoff if task.handoff is not None and task.handoff.waits else None
            by = handoff.by if handoff is not None else task.offered_by or task.created_by
            names = {m.account_id: m.name for m in await self._members(task.organization_id)}
            found.append(Waiting(await self._channel_name(task), task, names.get(by, by)))
        return tuple(found)

    async def _act(self, task: TeamTask, action: TeamTaskAction) -> TeamTask:
        data = action.model_dump_json(exclude_unset=True).encode()
        return await self._once("POST", f"/v1/tasks/{task.id}/actions", data, uuid.uuid4().hex)

    async def _once(self, method: str, path: str, data: bytes, key: str | None = None) -> TeamTask:
        """Sent again when the answer was lost: with the same key the hub does it only once."""
        try:
            return await self.ask(method, path, TeamTask, data=data, key=key)
        except HubUnreachable:
            try:
                return await self.ask(method, path, TeamTask, data=data, key=key)
            except HubUnreachable:
                raise TasksUnavailable(
                    "the hub did not answer, so look with task_list how the task stands before "
                    "you try again"
                ) from None

    async def _upload(self, channel: str, file: AttachmentUpload) -> TeamTaskFileAdd:
        return TeamTaskFileAdd(id=(await self.upload(channel, file)).id, made_by="agent")

    async def _channel_name(self, task: TeamTask) -> str:
        for page in await self.pages(f"/v1/orgs/{task.organization_id}/channels", ChannelPage):
            for channel in page.items:
                if channel.id == task.channel_id:
                    return channel.name
        return task.channel_id

    async def listed(self, channel: str | None, query: str | None) -> Listed:
        place = await self.find(channel)
        if query:
            page = await self._page(place.channel.id, {"q": query, "limit": str(SEARCHED)})
            return Listed(place.channel.name, page.items, page.next_cursor is not None)
        pages = [
            await self._page(place.channel.id, {"list": which, "limit": str(LISTED)})
            for which in ("now", "later")
        ]
        tasks = tuple(task for page in pages for task in page.items)
        return Listed(place.channel.name, tasks, any(page.next_cursor for page in pages))

    async def _body(self, place: Place, draft: TaskDraft, here: str | None) -> TeamTaskCreate:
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

    async def _members(self, organization: str) -> list[OrgMember]:
        pages = await self.pages(f"/v1/orgs/{organization}/members", OrgMemberPage)
        return [member for page in pages for member in page.items]

    async def _member(self, organization: str, name: str) -> OrgMember:
        """A colleague by name. People say names in other forms than they are written in, so a
        miss tells the agent who there is."""
        wanted, members = name.strip().removeprefix("@"), await self._members(organization)
        found = [m for m in members if same(m.name, wanted) or m.account_id == wanted]
        # "Aliya" for "Aliya Karimova", as people say it.
        found = found or [m for m in members if any(same(p, wanted) for p in m.name.split())]
        if len(found) == 1:
            return found[0]
        if found:
            fits = ", ".join(f"{m.name} ({m.account_id})" for m in found)
            raise TasksUnavailable(
                f"more than one person is called {name}: {fits}. Ask the person whom they mean, "
                "then name that one by the id in brackets"
            )
        names = ", ".join(m.name for m in members[:PEOPLE_NAMED])
        raise TasksUnavailable(
            f"nobody in the organization is called {name}. There are: {names}. If one of them is "
            "surely meant, use that name; else ask the person"
        )

    async def _person(self, place: Place, name: str) -> str:
        wanted = name.strip().removeprefix("@")
        found = {
            member.account_id
            for member in await self._members(place.channel.organization_id)
            if same(member.name, wanted) or member.account_id == wanted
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
            return await self.ask("POST", path, TeamTask, data=data, key=key)
        except HubUnreachable:
            # The answer may be what was lost: with the same key the hub gives it once more.
            try:
                return await self.ask("POST", path, TeamTask, data=data, key=key)
            except HubUnreachable:
                raise TasksUnavailable(
                    "the hub did not answer, so look with task_list if it is there before you "
                    "try again"
                ) from None

    async def _page(self, channel: str, query: dict[str, str]) -> TeamTaskPage:
        try:
            return await self.ask(
                "GET", f"/v1/channels/{channel}/tasks", TeamTaskPage, query=urlencode(query)
            )
        except HubUnreachable:
            raise TasksUnavailable("the hub did not answer, try again later") from None
