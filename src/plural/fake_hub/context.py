# pyright: reportPrivateUsage=false
# The context half of the fake hub, kept in its own file like the chat: it uses the hub's helpers
# (identity, members, channels) and the chat's event stream and uploads as its own.
"""What an organization and its channels know, on the fake hub (ADR 0027).

Kept in memory. Search is a plain word match over titles and bodies, ranked by how often the words
appear; the real hub does the same job with its database's full-text search.
"""

import re
from typing import TYPE_CHECKING

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from plural.protocol.hub import (
    CONTEXT_PINNED_MAX,
    Channel,
    ContextEntry,
    ContextEntryCreate,
    ContextEntryPage,
    ContextEntryUpdate,
    ContextEvent,
    ContextHit,
    ContextKind,
    ContextRevision,
    ContextRevisionPage,
    ContextSearchPage,
    ContextStatus,
    OrgMember,
    OrgRole,
)

if TYPE_CHECKING:
    from plural.fake_hub.app import FakeHub

_WORD = re.compile(r"\w{2,}", re.UNICODE)
HITS = 20
SNIPPET = 240


def _words(text: str) -> list[str]:
    return [word.lower() for word in _WORD.findall(text)]


def _admin(member: OrgMember) -> bool:
    return member.role in (OrgRole.OWNER, OrgRole.ADMIN)


class Context:
    """The context half of the fake hub; it shares the organizations and channels of `hub`."""

    def __init__(self, hub: "FakeHub") -> None:
        self.hub = hub
        self.entries: dict[str, ContextEntry] = {}
        self.revisions: dict[str, list[ContextRevision]] = {}

    # -- helpers ---------------------------------------------------------------------------------

    def _error(self, status: int, code: str, message: str) -> Exception:
        from plural.fake_hub.app import FakeHubError

        return FakeHubError(status, code, message)

    def _scope(self, organization_id: str, channel_id: str | None) -> list[ContextEntry]:
        return [
            e
            for e in self.entries.values()
            if e.organization_id == organization_id and e.channel_id == channel_id
        ]

    def _check_pinned(self, entry: ContextEntry) -> None:
        if not entry.pinned or entry.status != ContextStatus.ACTIVE:
            return
        pinned = sum(
            len(e.body)
            for e in self._scope(entry.organization_id, entry.channel_id)
            if e.pinned and e.status == ContextStatus.ACTIVE and e.id != entry.id
        )
        if pinned + len(entry.body) > CONTEXT_PINNED_MAX:
            raise self._error(
                422, "pinned_full", "pinned context holds at most 8000 characters; unpin something"
            )

    def _keep(self, entry: ContextEntry) -> ContextEntry:
        self._check_pinned(entry)
        self.entries[entry.id] = entry
        self.revisions.setdefault(entry.id, []).append(
            ContextRevision(
                version=entry.version,
                title=entry.title,
                body=entry.body,
                pinned=entry.pinned,
                status=entry.status,
                edited_by=entry.updated_by,
                edited_at=entry.updated_at,
            )
        )
        self.hub.chat._emit(entry.organization_id, ContextEvent(entry=entry))
        return entry

    def _entry(self, entry_id: str, account: str) -> tuple[ContextEntry, OrgMember]:
        entry = self.entries.get(entry_id)
        if entry is None:
            raise self._error(404, "not_found", "context entry not found")
        member = self.hub._member(entry.organization_id, account)
        return entry, member

    def _writable(self, channel: Channel | None) -> None:
        if channel is not None and channel.archived_at is not None:
            raise self._error(409, "channel_archived", "an archived channel is read-only")

    def _list(self, request: Request, entries: list[ContextEntry]) -> Response:
        asked = request.query_params.get("status", ContextStatus.ACTIVE.value)
        try:
            status = ContextStatus(asked)
        except ValueError:
            raise self._error(400, "bad_query", "status is active, proposed or archived") from None
        shown = sorted(
            (e for e in entries if e.status == status),
            key=lambda e: (not e.pinned, -e.updated_at.timestamp()),
        )
        return self.hub._json(ContextEntryPage(items=tuple(shown[:200])))

    async def _create(
        self, request: Request, account: str, organization_id: str, channel: Channel | None
    ) -> Response:
        member = self.hub._member(organization_id, account)
        self._writable(channel)
        asked = await self.hub._body(request, ContextEntryCreate)
        if channel is None and not asked.proposed and not _admin(member):
            raise self._error(
                403, "forbidden", "only owners and admins write the organization's context"
            )
        attachment = None
        if asked.attachment_id is not None:
            if channel is None:
                raise self._error(422, "bad_attachment", "a file goes in a channel's context")
            found = self.hub.chat.files.get(asked.attachment_id)
            if found is None or found[0].channel_id != channel.id or found[2] != account:
                raise self._error(422, "bad_attachment", "attach what you uploaded to this channel")
            if asked.attachment_id in self.hub.chat.sent_files:
                raise self._error(409, "attachment_sent", "that file is used already")
            attachment = found[0]
        now = self.hub.clock()
        entry = ContextEntry(
            id=self.hub._id("ctx"),
            organization_id=organization_id,
            channel_id=channel.id if channel else None,
            kind=asked.kind,
            title=asked.title,
            body=asked.body,
            attachment=attachment,
            pinned=asked.pinned,
            status=ContextStatus.PROPOSED if asked.proposed else ContextStatus.ACTIVE,
            source=asked.source,
            created_by=account,
            created_at=now,
            updated_by=account,
            updated_at=now,
            version=1,
        )
        self._keep(entry)
        if attachment is not None:
            self.hub.chat.sent_files.add(attachment.id)
        return self.hub._json(entry, 201)

    # -- routes ----------------------------------------------------------------------------------

    async def org_context(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        self.hub._member(organization_id, account)
        return self._list(request, self._scope(organization_id, None))

    async def create_org_context(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        return await self._create(request, account, str(request.path_params["organization"]), None)

    async def channel_context(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        return self._list(request, self._scope(channel.organization_id, channel.id))

    async def create_channel_context(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        return await self._create(request, account, channel.organization_id, channel)

    async def update_entry(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        entry, member = self._entry(str(request.path_params["entry"]), account)
        channel = self.hub.channels.get(entry.channel_id) if entry.channel_id else None
        self._writable(channel)
        asked = await self.hub._body(request, ContextEntryUpdate)
        if entry.channel_id is None and not _admin(member):
            raise self._error(
                403, "forbidden", "only owners and admins change the organization's context"
            )
        if (
            asked.status == ContextStatus.ARCHIVED
            and entry.created_by != account
            and not _admin(member)
        ):
            raise self._error(403, "forbidden", "only its author or an admin puts an entry away")
        if entry.kind == ContextKind.FILE and asked.body:
            raise self._error(422, "invalid_body", "a file entry has no text of its own")
        if entry.kind != ContextKind.FILE and asked.body is not None and not asked.body.strip():
            raise self._error(422, "invalid_body", "write what the entry says")
        changed = entry.model_copy(
            update={
                **asked.model_dump(include=asked.model_fields_set),
                "updated_by": account,
                "updated_at": self.hub.clock(),
                "version": entry.version + 1,
            }
        )
        return self.hub._json(self._keep(ContextEntry.model_validate(changed.model_dump())))

    async def history(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        entry, _ = self._entry(str(request.path_params["entry"]), account)
        kept = list(reversed(self.revisions.get(entry.id, [])))
        return self.hub._json(ContextRevisionPage(items=tuple(kept[:200])))

    async def search(self, request: Request) -> Response:
        """Active entries of the organization and its channels, or of one channel and the
        organization, ranked by how often the words of `q` appear in them."""
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        self.hub._member(organization_id, account)
        query = _words(request.query_params.get("q", ""))[:20]
        if not query:
            raise self._error(400, "bad_query", "say what to look for in q")
        channel_id = request.query_params.get("channel")
        if channel_id is not None:
            channel, _ = self.hub._channel(channel_id, account)
            if channel.organization_id != organization_id:
                raise self._error(404, "not_found", "channel not found")
        hits: list[ContextHit] = []
        for entry in self.entries.values():
            if entry.organization_id != organization_id or entry.status != ContextStatus.ACTIVE:
                continue
            if channel_id is not None and entry.channel_id not in (None, channel_id):
                continue
            title = _words(entry.title)
            body = _words(entry.body)
            score = sum(3 * title.count(word) + body.count(word) for word in query)
            if score == 0:
                continue
            hits.append(ContextHit(entry=entry, snippet=_snippet(entry.body, query), score=score))
        hits.sort(key=lambda hit: -hit.score)
        return self.hub._json(ContextSearchPage(items=tuple(hits[:HITS])))

    def routes(self) -> list[Route]:
        return [
            Route("/v1/orgs/{organization}/context", self.org_context, methods=["GET"]),
            Route("/v1/orgs/{organization}/context", self.create_org_context, methods=["POST"]),
            Route("/v1/orgs/{organization}/context/search", self.search, methods=["GET"]),
            Route("/v1/channels/{channel}/context", self.channel_context, methods=["GET"]),
            Route("/v1/channels/{channel}/context", self.create_channel_context, methods=["POST"]),
            Route("/v1/context/{entry}", self.update_entry, methods=["PATCH"]),
            Route("/v1/context/{entry}/history", self.history, methods=["GET"]),
        ]


def _snippet(body: str, query: list[str]) -> str:
    """The stretch of `body` around the first word of the query found in it."""
    low = body.lower()
    at = min((i for i in (low.find(word) for word in query) if i >= 0), default=0)
    start = max(0, at - SNIPPET // 3)
    piece = body[start : start + SNIPPET].strip()
    return ("…" if start > 0 else "") + piece + ("…" if start + SNIPPET < len(body) else "")
