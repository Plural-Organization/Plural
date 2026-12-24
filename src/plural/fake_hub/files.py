# pyright: reportPrivateUsage=false
# The files of the fake hub, kept in their own file like its tasks: they use the hub's helpers
# (identity, members, channels) and the chat's uploads and event stream as their own.
"""The files of a channel on the public fake (ADR 0062).

Nothing is copied: a file is an attachment that a message sent, a page shows or a task has, or one
somebody added here. Only what cannot be read from those is kept: later versions and notes.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Literal

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from plural.protocol.hub import (
    FILE_NOTES_MAX,
    FILE_VERSIONS_MAX,
    Attachment,
    Channel,
    ChannelFile,
    ChannelFileAdd,
    ChannelFileDetail,
    ChannelFilePage,
    FileEvent,
    FileNote,
    FileNoteCreate,
    FileNoteUpdate,
    FileSource,
    FileVersion,
    FileVersionAdd,
    OrgMember,
    OrgRole,
    RemovedEvent,
    RoomVisibility,
)

if TYPE_CHECKING:
    from plural.fake_hub.app import FakeHub


def _error(status: int, code: str, message: str) -> Exception:
    from plural.fake_hub.app import FakeHubError

    return FakeHubError(status, code, message)


@dataclass(frozen=True, slots=True)
class _Version:
    attachment: str
    made_by: Literal["person", "agent"]
    by: str
    at: datetime
    room: str | None = None


class Files:
    """The files half of the fake hub; it shares the channels and the uploads of `hub`."""

    def __init__(self, hub: "FakeHub") -> None:
        self.hub = hub
        # The versions of a file by its id, the first first. A file that came another way and has
        # only one is not here.
        self.versions: dict[str, list[_Version]] = {}
        self.notes: dict[str, list[FileNote]] = {}

    # -- helpers ---------------------------------------------------------------------------------

    def holds(self, attachment_id: str) -> bool:
        return any(attachment_id == v.attachment for all_ in self.versions.values() for v in all_)

    def latest(self, attachment_id: str) -> str:
        """The attachment a link to a file leads to now."""
        versions = self.versions.get(self._root(attachment_id))
        return versions[-1].attachment if versions else attachment_id

    def forget(self, attachment_id: str) -> None:
        self.notes.pop(attachment_id, None)

    def forget_channels(self, channels: set[str]) -> None:
        for file_id in [
            i for i in (*self.versions, *self.notes) if self._attachment(i).channel_id in channels
        ]:
            self.versions.pop(file_id, None)
            self.notes.pop(file_id, None)

    def _root(self, attachment_id: str) -> str:
        for file_id, versions in self.versions.items():
            if any(version.attachment == attachment_id for version in versions):
                return file_id
        return attachment_id

    def _attachment(self, attachment_id: str) -> Attachment:
        return self.hub.chat.files[attachment_id][0]

    def _history(self, file_id: str) -> list[_Version]:
        if (kept := self.versions.get(file_id)) is not None:
            return kept
        _, _, by, at = self.hub.chat.files[file_id]
        on_task = next(
            (h for t in self.hub.tasks.tasks.values() for h in t.files if h.file.id == file_id),
            None,
        )
        return [_Version(file_id, on_task.made_by if on_task else "person", by, at)]

    def _open_room(self, room_id: str | None) -> str | None:
        room = self.hub.rooms.get(room_id) if room_id is not None else None
        return room_id if room is not None and room.visibility == RoomVisibility.OPEN else None

    def _source(self, file_id: str) -> FileSource:
        for message in self.hub.chat.messages.values():
            if any(item.id == file_id for item in message.attachments):
                topic = self.hub.chat.topics.get(message.topic_id or "")
                return FileSource(
                    kind="chat",
                    id=message.id,
                    topic_id=message.topic_id,
                    title=topic.title if topic else None,
                )
        for task in self.hub.tasks.tasks.values():
            if any(held.file.id == file_id for held in task.files):
                return FileSource(kind="task", id=task.id, title=task.title)
        room = self._open_room(self._history(file_id)[0].room)
        if room is not None:
            return FileSource(kind="session", id=room, title=self.hub.rooms[room].title)
        for entry_id, shown in self.hub.context.files.items():
            if file_id in shown and file_id not in self.versions:
                title = self.hub.context.entries[entry_id].title
                return FileSource(kind="page", id=entry_id, title=title or None)
        return FileSource(kind="added")

    def _view(self, file_id: str) -> ChannelFile:
        history = self._history(file_id)
        first, last = history[0], history[-1]
        attachment = self._attachment(last.attachment)
        return ChannelFile(
            id=file_id,
            organization_id=self.hub.channels[attachment.channel_id].organization_id,
            channel_id=attachment.channel_id,
            file=attachment,
            version=len(history),
            made_by=last.made_by,
            source=self._source(file_id),
            created_by=first.by,
            created_at=first.at,
            updated_by=last.by,
            updated_at=last.at,
            open_notes=sum(note.resolved_at is None for note in self.notes.get(file_id, ())),
        )

    def _detail(self, file_id: str) -> ChannelFileDetail:
        history = self._history(file_id)
        versions = [
            FileVersion(
                number=number,
                file=self._attachment(version.attachment),
                made_by=version.made_by,
                by=version.by,
                at=version.at,
                room_id=self._open_room(version.room),
            )
            for number, version in enumerate(history, 1)
        ]
        return ChannelFileDetail(
            file=self._view(file_id),
            versions=tuple(reversed(versions)),
            notes=tuple(self.notes.get(file_id, ())),
        )

    def _told(self, channel: Channel, file_id: str) -> ChannelFileDetail:
        shown = self._detail(file_id)
        self.hub.chat._emit(channel.organization_id, FileEvent(file=shown.file))
        return shown

    def _file(self, attachment_id: str, account: str) -> tuple[str, Channel, OrgMember]:
        """The file an id leads to, also the id of a later version of it."""
        found = self.hub.chat.files.get(attachment_id)
        channel = self.hub.channels.get(found[0].channel_id) if found else None
        member = self.hub.members.get((channel.organization_id, account)) if channel else None
        if (
            found is None
            or channel is None
            or member is None
            or found[0].kind == "audio"
            or not self.hub.chat.opened(attachment_id)
        ):
            raise _error(404, "not_found", "file not found")
        return self._root(attachment_id), channel, member

    @staticmethod
    def _writable(channel: Channel) -> None:
        if channel.archived_at is not None:
            raise _error(409, "channel_archived", "an archived channel is read-only")

    def _taken(self, channel: Channel, account: str, asked: ChannelFileAdd) -> _Version:
        """An upload of the sender's to this channel, that is nowhere else."""
        found = self.hub.chat.files.get(asked.attachment)
        if found is None or found[0].channel_id != channel.id or found[2] != account:
            raise _error(422, "bad_attachment", "send what you uploaded to this channel")
        if found[0].kind == "audio":
            raise _error(422, "bad_attachment", "a voice message is not a file")
        if self.hub.chat.opened(asked.attachment):
            raise _error(409, "attachment_sent", "that attachment is used already")
        if asked.room_id is not None:
            room = self.hub.rooms.get(asked.room_id)
            if room is None or room.channel_id != channel.id or room.owner_account_id != account:
                raise _error(422, "private_room", "name your own session in this channel")
        return _Version(
            asked.attachment, asked.made_by, account, self.hub.clock(), room=asked.room_id
        )

    # -- routes ----------------------------------------------------------------------------------

    async def listed(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        params = request.query_params
        made_by = params.get("made_by")
        try:
            limit, start = int(params.get("limit", "50")), int(params.get("cursor", "0"))
        except ValueError:
            raise _error(400, "bad_page", "limit and cursor are not valid") from None
        if not 1 <= limit <= 100 or start < 0:
            raise _error(400, "bad_page", "limit must be 1-100")
        if made_by not in (None, "person", "agent"):
            raise _error(400, "bad_query", "made_by is person or agent")
        words = params.get("q", "").casefold().split()
        chat = self.hub.chat
        found = [
            self._view(name)
            for name, (item, _, _, _) in chat.files.items()
            if item.channel_id == channel.id
            and item.kind != "audio"
            and chat.opened(name)
            and self._root(name) == name
        ]
        found = [
            file
            for file in found
            if made_by in (None, file.made_by)
            and all(word in file.file.name.casefold() for word in words)
        ]
        found.sort(key=lambda file: (file.updated_at, file.id), reverse=True)
        more = len(found) > start + limit
        return self.hub._json(
            ChannelFilePage(
                items=tuple(found[start : start + limit]),
                next_cursor=str(start + limit) if more else None,
            )
        )

    async def add(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, ChannelFileAdd)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        kept = self.versions.get(asked.attachment)
        if kept is not None and kept[0].by == account:
            return self.hub._json(self._detail(asked.attachment), 201)  # The answer was lost.
        self._writable(channel)
        self.versions[asked.attachment] = [self._taken(channel, account, asked)]
        return self.hub._json(self._told(channel, asked.attachment), 201)

    async def read(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        file_id, _, _ = self._file(str(request.path_params["file"]), account)
        return self.hub._json(self._detail(file_id))

    async def add_version(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, FileVersionAdd)
        file_id, channel, _ = self._file(str(request.path_params["file"]), account)
        history = self._history(file_id)
        if any(v.attachment == asked.attachment and v.by == account for v in history[1:]):
            return self.hub._json(self._detail(file_id), 201)  # The answer was lost.
        self._writable(channel)
        if asked.base_version != len(history):
            raise _error(409, "file_changed", "somebody added a version: read it again first")
        if len(history) >= FILE_VERSIONS_MAX:
            raise _error(409, "too_many_versions", f"a file keeps {FILE_VERSIONS_MAX} versions")
        version = self._taken(channel, account, asked)
        self.versions[file_id] = [*history, version]
        self.notes[file_id] = [
            note.model_copy(
                update={
                    "resolved_at": version.at,
                    "resolved_by": account,
                    "resolved_in": len(history) + 1,
                }
            )
            if note.id in asked.resolves and note.resolved_at is None
            else note
            for note in self.notes.get(file_id, ())
        ]
        return self.hub._json(self._told(channel, file_id), 201)

    async def remove(self, request: Request) -> Response:
        """For good, with its versions and notes: who added it or an admin. What a message, a page
        or a task still has is taken away there."""
        account, _, _ = await self.hub._identity(request)
        file_id, channel, member = self._file(str(request.path_params["file"]), account)
        self._writable(channel)
        history = self._history(file_id)
        if account != history[0].by and member.role not in (OrgRole.OWNER, OrgRole.ADMIN):
            raise _error(403, "forbidden", "only who added a file or an admin deletes it")
        chat = self.hub.chat
        if any(
            v.attachment in chat.sent_files
            or self.hub.context.shows(v.attachment)
            or self.hub.tasks.holds(v.attachment)
            for v in history
        ):
            raise _error(409, "file_in_use", "a message, a page or a task still has this file")
        del self.versions[file_id]
        self.notes.pop(file_id, None)
        chat.release([version.attachment for version in history])
        chat._emit(
            channel.organization_id,
            RemovedEvent(what="file", id=file_id, channel_id=channel.id),
        )
        return Response(status_code=204)

    async def add_note(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        token, previous = await self.hub._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self.hub._body(request, FileNoteCreate)
        file_id, channel, _ = self._file(str(request.path_params["file"]), account)
        self._writable(channel)
        if asked.version > len(self._history(file_id)):
            raise _error(422, "bad_version", "the file has no such version")
        notes = self.notes.setdefault(file_id, [])
        if len(notes) >= FILE_NOTES_MAX:
            raise _error(409, "too_many_notes", f"a file holds at most {FILE_NOTES_MAX} notes")
        notes.append(
            FileNote(
                id=self.hub._id("fnt"),
                author=account,
                created_at=self.hub.clock(),
                **asked.model_dump(),
            )
        )
        return self.hub._remember(token, self._told(channel, file_id), 201)

    def _note(self, file_id: str, note_id: str) -> int:
        for index, note in enumerate(self.notes.get(file_id, ())):
            if note.id == note_id:
                return index
        raise _error(404, "not_found", "note not found")

    async def update_note(self, request: Request) -> Response:
        """Any member closes a note or opens it again."""
        account, _, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, FileNoteUpdate)
        file_id, channel, _ = self._file(str(request.path_params["file"]), account)
        self._writable(channel)
        index = self._note(file_id, str(request.path_params["note"]))
        note = self.notes[file_id][index]
        if (note.resolved_at is not None) != asked.resolved:
            self.notes[file_id][index] = note.model_copy(
                update={
                    "resolved_at": self.hub.clock() if asked.resolved else None,
                    "resolved_by": account if asked.resolved else None,
                    "resolved_in": None,
                }
            )
        return self.hub._json(self._told(channel, file_id))

    async def remove_note(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        file_id, channel, member = self._file(str(request.path_params["file"]), account)
        self._writable(channel)
        index = self._note(file_id, str(request.path_params["note"]))
        author = self.notes[file_id][index].author
        if account != author and member.role not in (OrgRole.OWNER, OrgRole.ADMIN):
            raise _error(403, "forbidden", "only its author or an admin deletes a note")
        del self.notes[file_id][index]
        return self.hub._json(self._told(channel, file_id))

    def routes(self) -> list[Route]:
        note = "/v1/files/{file}/notes/{note}"
        return [
            Route("/v1/channels/{channel}/files", self.listed, methods=["GET"]),
            Route("/v1/channels/{channel}/files", self.add, methods=["POST"]),
            Route("/v1/files/{file}", self.read, methods=["GET"]),
            Route("/v1/files/{file}", self.remove, methods=["DELETE"]),
            Route("/v1/files/{file}/versions", self.add_version, methods=["POST"]),
            Route("/v1/files/{file}/notes", self.add_note, methods=["POST"]),
            Route(note, self.update_note, methods=["PATCH"]),
            Route(note, self.remove_note, methods=["DELETE"]),
        ]
