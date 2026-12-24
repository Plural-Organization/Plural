"""The agent's way to the files of a channel (ADR 0062), asked of the hub as the signed-in account.
It remembers which version of each file this session read, so a new one is made from that."""

import base64
import binascii
from collections.abc import Callable, Sequence
from typing import Final
from urllib.parse import urlencode

from pydantic import BaseModel

from plural.agent.tools.extra.team_files import FoundFiles, OpenedFile, SentFile
from plural.agent.tools.extra.team_tasks import TasksUnavailable
from plural.host.hub import HubUnreachable
from plural.host.org_context import Forward
from plural.host.team_channels import HubChannels
from plural.protocol.hub import (
    AttachmentData,
    AttachmentUpload,
    ChannelFile,
    ChannelFileAdd,
    ChannelFileDetail,
    ChannelFilePage,
    ChannelPage,
    FileVersionAdd,
)

LISTED: Final = 50
NO_ANSWER: Final = "the hub did not answer, try again later"


class HubFiles(HubChannels):
    def __init__(
        self,
        client: Forward,
        channel: Callable[[], str | None] = lambda: None,
        *,
        room: str | None = None,
    ) -> None:
        super().__init__(client, channel)
        self._room = room
        self._read: dict[str, int] = {}
        self._called: dict[str, str] = {}

    async def listed(self, channel: str | None, query: str | None) -> FoundFiles:
        place = await self.find(channel)
        asked = {"limit": str(LISTED)} | ({"q": query} if query else {})
        path = f"/v1/channels/{place.channel.id}/files"
        page = await self._get(path, ChannelFilePage, urlencode(asked))
        return FoundFiles(place.channel.name, page.items, page.next_cursor is not None)

    async def opened(self, file: str, version: int | None) -> OpenedFile:
        asked = file.removeprefix("plural-attachment:")
        detail = await self._get(f"/v1/files/{asked}", ChannelFileDetail)
        number = detail.file.version if version is None else version
        held = next((v for v in detail.versions if v.number == number), None)
        if held is None:
            raise TasksUnavailable(f"it has no v{number}: the latest is v{detail.file.version}")
        got = await self._get(f"/v1/attachments/{held.file.id}", AttachmentData)
        try:
            data = base64.b64decode(got.data, validate=True)
        except (binascii.Error, ValueError):
            raise TasksUnavailable("the hub sent a file this version cannot read") from None
        self._read[detail.file.id] = number
        self._called[asked] = self._called[detail.file.id] = detail.file.file.name
        return OpenedFile(await self._name(detail.file), detail, number, data)

    async def read_before(self, file: str) -> OpenedFile:
        asked = file.removeprefix("plural-attachment:")
        base = self._base(await self._get(f"/v1/files/{asked}", ChannelFileDetail))
        return await self.opened(file, base)

    def named(self, file: str) -> str | None:
        return self._called.get(file.removeprefix("plural-attachment:"))

    def _base(self, detail: ChannelFileDetail) -> int:
        """The version this session read, when a new one may be made from it."""
        now, read = detail.file, self._read.get(detail.file.id)
        if read is None:
            raise TasksUnavailable("read it with `file_read` first: a version is made from one")
        if read != now.version:
            raise TasksUnavailable(
                f"this session read v{read}, and the latest is v{now.version}. Read it again and "
                "carry your change over"
            )
        return read

    async def sent(self, channel: str | None, upload: AttachmentUpload) -> SentFile:
        place = await self.find(channel)
        # Asked before the upload, so a hub without files takes none.
        path = f"/v1/channels/{place.channel.id}/files"
        await self._get(path, ChannelFilePage, "limit=1")
        made = await self.upload(place.channel.id, upload)
        asked = ChannelFileAdd(
            attachment=made.id, made_by="agent", room_id=self._here(place.channel.id)
        )
        return self._kept(place.channel.name, await self._post(path, asked))

    async def sent_version(
        self, file: str, upload: AttachmentUpload, answers: Sequence[str]
    ) -> SentFile:
        asked = file.removeprefix("plural-attachment:")
        detail = await self._get(f"/v1/files/{asked}", ChannelFileDetail)
        now, read = detail.file, self._base(detail)
        unknown = set(answers) - {note.id for note in detail.notes}
        if unknown:
            raise TasksUnavailable(f"it has no note {', '.join(sorted(unknown))}")
        made = await self.upload(now.channel_id, upload)
        body = FileVersionAdd(
            attachment=made.id,
            made_by="agent",
            room_id=self._here(now.channel_id),
            base_version=read,
            resolves=tuple(answers),
        )
        sent = await self._post(f"/v1/files/{now.id}/versions", body)
        return self._kept(await self._name(now), sent)

    def _here(self, channel: str) -> str | None:
        """This session, when colleagues of that channel know of it."""
        return self._room if self._channel() == channel else None

    def _kept(self, channel: str, detail: ChannelFileDetail) -> SentFile:
        self._read[detail.file.id] = detail.file.version
        self._called[detail.file.id] = detail.file.file.name
        return SentFile(channel, detail.file)

    async def _name(self, file: ChannelFile) -> str:
        for page in await self.pages(f"/v1/orgs/{file.organization_id}/channels", ChannelPage):
            for channel in page.items:
                if channel.id == file.channel_id:
                    return channel.name
        return file.channel_id

    async def _get[T: BaseModel](self, path: str, answer: type[T], query: str = "") -> T:
        try:
            return await self.ask("GET", path, answer, query=query)
        except HubUnreachable:
            raise TasksUnavailable(NO_ANSWER) from None

    async def _post(self, path: str, body: ChannelFileAdd) -> ChannelFileDetail:
        data = body.model_dump_json(exclude_none=True).encode()
        try:
            return await self.ask("POST", path, ChannelFileDetail, data=data)
        except HubUnreachable:
            # The answer may be what was lost: the hub takes the same upload only once.
            try:
                return await self.ask("POST", path, ChannelFileDetail, data=data)
            except HubUnreachable:
                raise TasksUnavailable(NO_ANSWER) from None
