"""What the agent does in a channel for the person who asked it (ADR 0064), sent to the hub as the
signed-in account: a task changed, a note left on a file, a message in the chat."""

import re
import uuid
from typing import Final
from urllib.parse import quote

from pydantic import BaseModel

from plural.agent.tools.extra.team_acts import Act
from plural.agent.tools.extra.team_tasks import TasksUnavailable
from plural.host.hub import HubUnreachable
from plural.host.team_channels import Place
from plural.host.team_tasks import HubTasks
from plural.protocol.hub import (
    ChannelFile,
    ChannelFileDetail,
    ChatMessage,
    FileNoteCreate,
    FileNoteUpdate,
    HubWrite,
    MessageCreate,
    OrgMemberPage,
    TaskShelf,
    TaskVerb,
    TeamTask,
    TeamTaskAction,
    TeamTaskUpdate,
)

NO_ANSWER: Final = (
    "the hub did not answer, so it may or may not have been done: look before you try again"
)
MENTIONS_MAX: Final = 50
VERBS: Final[dict[Act, TaskVerb]] = {
    "now": TaskVerb.MOVE,
    "later": TaskVerb.MOVE,
    "accept": TaskVerb.OPEN,
    "done": TaskVerb.DONE,
    "drop": TaskVerb.DROP,
    "reopen": TaskVerb.REOPEN,
    "give_back": TaskVerb.GIVE_BACK,
    "resume": TaskVerb.RESUME,
    "ask_review": TaskVerb.ASK_REVIEW,
    "reviewed": TaskVerb.REVIEWED,
    "archive": TaskVerb.ARCHIVE,
    "restore": TaskVerb.RESTORE,
}


class HubActs(HubTasks):
    async def task_id(self, channel: str | None, task: str | None) -> str:
        """A task by its number, its id, or None for the one this session was started for."""
        if task is None:
            if (own := await self._own()) is None:
                raise TasksUnavailable("this session was not started for a task, so say which one")
            return own
        wanted = task.strip()
        if wanted.startswith("tsk_"):
            return wanted
        return await self._earlier((await self.find(channel)).channel.id, wanted)

    async def read(self, task: str) -> TeamTask:
        return await self._get(f"/v1/tasks/{quote(task, safe='')}", TeamTask)

    async def act(
        self, channel: str | None, task: str | None, act: Act, person: str | None
    ) -> tuple[TeamTask, str]:
        found = await self.read(await self.task_id(channel, task))
        fields: dict[str, object] = {"verb": VERBS[act]}
        if act in ("now", "later"):
            fields["shelf"] = TaskShelf(act)
        if person is not None:
            fields["to_account"] = (await self._member(found.organization_id, person)).account_id
        body = TeamTaskAction.model_validate(fields)
        done = await self._send("POST", f"/v1/tasks/{found.id}/actions", body, TeamTask)
        return done, await self._channel_name(done)

    async def rewrite(
        self, channel: str | None, task: str | None, title: str | None, text: str | None
    ) -> tuple[TeamTask, str]:
        found = await self.read(await self.task_id(channel, task))
        fields: dict[str, object] = {"text_version": found.text_version}
        if title is not None:
            fields["title"] = " ".join(title.split())
        if text is not None:
            fields["text"] = text.strip()
        body = TeamTaskUpdate.model_validate(fields)
        done = await self._send("PATCH", f"/v1/tasks/{found.id}", body, TeamTask)
        return done, await self._channel_name(done)

    async def note(
        self, file: str, body: str | None, quote: str | None, close: tuple[str, ...]
    ) -> tuple[ChannelFile, str]:
        path = f"/v1/files/{file.removeprefix('plural-attachment:')}"
        detail = await self._get(path, ChannelFileDetail)
        path = f"/v1/files/{detail.file.id}"
        unknown = set(close) - {note.id for note in detail.notes}
        if unknown:
            raise TasksUnavailable(f"it has no note {', '.join(sorted(unknown))}")
        if body is not None:
            made = FileNoteCreate(version=detail.file.version, body=body.strip(), quote=quote)
            detail = await self._send("POST", f"{path}/notes", made, ChannelFileDetail)
        for note in dict.fromkeys(close):
            closed = FileNoteUpdate(resolved=True)
            detail = await self._send("PATCH", f"{path}/notes/{note}", closed, ChannelFileDetail)
        place = await self.find(detail.file.channel_id)
        return detail.file, place.channel.name

    async def say(self, channel: str | None, text: str) -> str:
        place = await self.find(channel)
        said = MessageCreate(body=text.strip(), mentions=await self._named(place, text))
        path = f"/v1/channels/{place.channel.id}/messages"
        await self._send("POST", path, said, ChatMessage)
        return place.channel.name

    async def _named(self, place: Place, text: str) -> tuple[str, ...]:
        """Who is meant by an '@Name' in the text, as the app's own chat box reads it."""
        if "@" not in text:
            return ()
        path = f"/v1/orgs/{place.channel.organization_id}/members"
        found = [
            member.account_id
            for page in await self.pages(path, OrgMemberPage)
            for member in page.items
            if re.search(rf"@{re.escape(member.name)}(?![^\s@,.!?:;])", text, re.IGNORECASE)
        ]
        return tuple(found[:MENTIONS_MAX])

    async def _get[T: BaseModel](self, path: str, answer: type[T]) -> T:
        try:
            return await self.ask("GET", path, answer)
        except HubUnreachable:
            raise TasksUnavailable("the hub did not answer, try again later") from None

    async def _send[T: BaseModel](
        self, method: str, path: str, body: HubWrite, answer: type[T]
    ) -> T:
        data = body.model_dump_json(exclude_unset=True).encode()
        key = uuid.uuid4().hex
        try:
            return await self.ask(method, path, answer, data=data, key=key)
        except HubUnreachable:
            # The answer may be what was lost: with the same key the hub does it only once.
            try:
                return await self.ask(method, path, answer, data=data, key=key)
            except HubUnreachable:
                raise TasksUnavailable(NO_ANSWER) from None
