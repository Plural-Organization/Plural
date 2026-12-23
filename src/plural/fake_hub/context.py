# pyright: reportPrivateUsage=false
# The context half of the fake hub, kept in its own file like the chat: it uses the hub's helpers
# (identity, members, channels) and the chat's event stream as its own.
"""What an organization and its channels know, as pages, on the fake hub (ADR 0027).

Kept in memory. Search is a plain word match over titles and bodies, ranked by how often the words
appear; the real hub does the same job with its database's full-text search.
"""

import re
from datetime import timedelta
from typing import TYPE_CHECKING

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from plural.protocol.hub import (
    CONTEXT_PINNED_MAX,
    CONTEXT_VERSION_GAP_S,
    Channel,
    ContextBrief,
    ContextEntry,
    ContextEntryCreate,
    ContextEntryPage,
    ContextEntryUpdate,
    ContextEvent,
    ContextHit,
    ContextRevision,
    ContextRevisionPage,
    ContextSearchPage,
    ContextStatus,
    OrgMember,
    OrgRole,
    RemovedEvent,
)

if TYPE_CHECKING:
    from plural.fake_hub.app import FakeHub

_FILE = re.compile(r"plural-attachment:(\w+)")
_WORD = re.compile(r"\w{2,}", re.UNICODE)
HITS = 20
SNIPPET = 240
# What a person types into a page: edits of only these join the version before them.
_CONTENT = {"title", "body", "icon"}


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
        # The files each page shows: open to whoever reads it, and kept as long as it is.
        self.files: dict[str, set[str]] = {}

    # -- helpers ---------------------------------------------------------------------------------

    def _error(self, status: int, code: str, message: str) -> Exception:
        from plural.fake_hub.app import FakeHubError

        return FakeHubError(status, code, message)

    def shows(self, attachment_id: str) -> bool:
        return any(attachment_id in shown for shown in self.files.values())

    def _show(self, entry: ContextEntry, before: str) -> None:
        """Naming an id opens nobody's unsent upload: a file has to be open to the others already,
        or be put there now by whoever uploaded it. A direct message's file never goes on a page."""
        chat = self.hub.chat
        added = set(_FILE.findall(entry.body)) - set(_FILE.findall(before))
        for name in _FILE.findall(entry.body):
            found = chat.files.get(name)
            channel = self.hub.channels.get(found[0].channel_id) if found else None
            if found is None or channel is None or channel.organization_id != entry.organization_id:
                continue
            if chat.opened(name) or (name in added and found[2] == entry.updated_by):
                self.files.setdefault(entry.id, set()).add(name)

    def _scope(self, organization_id: str, channel_id: str | None) -> list[ContextEntry]:
        return [
            e
            for e in self.entries.values()
            if e.organization_id == organization_id and e.channel_id == channel_id
        ]

    def _children(self, entry: ContextEntry) -> list[ContextEntry]:
        return [e for e in self.entries.values() if e.parent_id == entry.id]

    def _check_pinned(self, entry: ContextEntry) -> None:
        if not entry.pinned or entry.status != ContextStatus.ACTIVE:
            return
        pinned = sum(
            len(e.title) + len(e.body)
            for e in self._scope(entry.organization_id, entry.channel_id)
            if e.pinned and e.status == ContextStatus.ACTIVE and e.id != entry.id
        )
        if pinned + len(entry.title) + len(entry.body) > CONTEXT_PINNED_MAX:
            raise self._error(
                422, "pinned_full", "pinned context holds at most 8000 characters; unpin something"
            )

    def _keep(self, entry: ContextEntry, *, joins: bool = False) -> ContextEntry:
        """Store `entry` and its version. `joins`: the change was typing, and goes into the last
        version when the same person made that one a moment ago."""
        self._check_pinned(entry)
        kept = self.revisions.setdefault(entry.id, [])
        last = kept[-1] if kept else None
        if (
            joins
            and last is not None
            and last.edited_by == entry.updated_by
            and entry.updated_at - last.edited_at <= timedelta(seconds=CONTEXT_VERSION_GAP_S)
        ):
            kept.pop()
        self._show(entry, self.entries[entry.id].body if entry.id in self.entries else "")
        entry = entry.model_copy(update={"version": len(kept) + 1})
        kept.append(
            ContextRevision(
                version=entry.version,
                icon=entry.icon,
                title=entry.title,
                body=entry.body,
                pinned=entry.pinned,
                status=entry.status,
                edited_by=entry.updated_by,
                edited_at=entry.updated_at,
            )
        )
        self.entries[entry.id] = entry
        self.hub.chat._emit(entry.organization_id, ContextEvent(entry=entry))
        return entry

    def _entry(self, entry_id: str, account: str) -> tuple[ContextEntry, OrgMember]:
        entry = self.entries.get(entry_id)
        if entry is None:
            raise self._error(404, "not_found", "page not found")
        member = self.hub._member(entry.organization_id, account)
        return entry, member

    def _writable(self, channel: Channel | None) -> None:
        if channel is not None and channel.archived_at is not None:
            raise self._error(409, "channel_archived", "an archived channel is read-only")

    def _parent(self, organization_id: str, channel_id: str | None, parent_id: str) -> ContextEntry:
        parent = self.entries.get(parent_id)
        if (
            parent is None
            or parent.organization_id != organization_id
            or parent.channel_id != channel_id
        ):
            raise self._error(422, "bad_parent", "a page goes under a page of the same context")
        if parent.status == ContextStatus.ARCHIVED:
            raise self._error(409, "parent_archived", "bring the page above back first")
        return parent

    def _last(self, organization_id: str, channel_id: str | None, parent_id: str | None) -> float:
        siblings = [
            e.position for e in self._scope(organization_id, channel_id) if e.parent_id == parent_id
        ]
        return max(siblings, default=0.0) + 1.0

    def _list(self, request: Request, entries: list[ContextEntry]) -> Response:
        asked = request.query_params.get("status", ContextStatus.ACTIVE.value)
        try:
            status = ContextStatus(asked)
        except ValueError:
            raise self._error(400, "bad_query", "status is active, proposed or archived") from None
        shown = sorted((e for e in entries if e.status == status), key=lambda e: e.position)
        return self.hub._json(ContextEntryPage(items=tuple(shown[:500])))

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
        channel_id = channel.id if channel else None
        # An agent's suggestion for a channel goes straight in when an admin lets its owner's
        # agents write there; the organization's context always waits for a person.
        straight_in = (
            asked.proposed
            and channel is not None
            and asked.source is not None
            and asked.source.by == "agent"
            and member.agent_writes_context
        )
        if asked.parent_id is not None:
            self._parent(organization_id, channel_id, asked.parent_id)
        now = self.hub.clock()
        entry = ContextEntry(
            id=self.hub._id("ctx"),
            organization_id=organization_id,
            channel_id=channel_id,
            parent_id=asked.parent_id,
            position=asked.position
            if asked.position is not None
            else self._last(organization_id, channel_id, asked.parent_id),
            icon=asked.icon,
            title=asked.title,
            body=asked.body,
            pinned=asked.pinned,
            status=ContextStatus.PROPOSED
            if asked.proposed and not straight_in
            else ContextStatus.ACTIVE,
            source=asked.source,
            created_by=account,
            created_at=now,
            updated_by=account,
            updated_at=now,
            version=1,
        )
        return self.hub._json(self._keep(entry), 201)

    def _restatus(self, entry: ContextEntry, status: ContextStatus, account: str) -> None:
        """Archive or bring back the pages under `entry` with it."""
        for child in self._children(entry):
            if child.status == status or child.status == ContextStatus.PROPOSED:
                continue
            changed = child.model_copy(
                update={"status": status, "updated_by": account, "updated_at": self.hub.clock()}
            )
            self._keep(changed)
            self._restatus(changed, status, account)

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
        sent = asked.model_fields_set
        if entry.channel_id is None and not _admin(member):
            raise self._error(
                403, "forbidden", "only owners and admins change the organization's context"
            )
        if (
            asked.status == ContextStatus.ARCHIVED
            and entry.created_by != account
            and not _admin(member)
        ):
            raise self._error(403, "forbidden", "only its author or an admin puts a page away")
        if "parent_id" in sent and asked.parent_id is not None:
            parent = self._parent(entry.organization_id, entry.channel_id, asked.parent_id)
            while parent is not None:
                if parent.id == entry.id:
                    raise self._error(422, "bad_parent", "a page cannot go under itself")
                parent = self.entries.get(parent.parent_id) if parent.parent_id else None
        update = asked.model_dump(include=sent)
        if "parent_id" in sent and "position" not in sent:
            update["position"] = self._last(
                entry.organization_id, entry.channel_id, asked.parent_id
            )
        changed = entry.model_copy(
            update={**update, "updated_by": account, "updated_at": self.hub.clock()}
        )
        changed = self._keep(
            ContextEntry.model_validate(changed.model_dump()), joins=sent <= _CONTENT
        )
        if asked.status is not None and asked.status != entry.status:
            self._restatus(changed, asked.status, account)
        return self.hub._json(changed)

    async def delete_entry(self, request: Request) -> Response:
        """A page put away or a suggestion, gone for good with the pages under it."""
        account, _, _ = await self.hub._identity(request)
        entry, member = self._entry(str(request.path_params["entry"]), account)
        if entry.status == ContextStatus.ACTIVE:
            raise self._error(409, "not_archived", "put a page away before deleting it")
        if entry.channel_id is None and not _admin(member):
            raise self._error(
                403, "forbidden", "only owners and admins delete the organization's pages"
            )
        if entry.created_by != account and not _admin(member):
            raise self._error(403, "forbidden", "only its author or an admin deletes a page")
        self._drop(entry)
        return Response(status_code=204)

    def _drop(self, entry: ContextEntry) -> None:
        for child in self._children(entry):
            self._drop(child)
        self.hub.chat.release(self.files.pop(entry.id, ()))
        self.entries.pop(entry.id, None)
        self.revisions.pop(entry.id, None)
        self.hub.chat._emit(
            entry.organization_id,
            RemovedEvent(what="context", id=entry.id, channel_id=entry.channel_id),
        )

    def forget_organization(self, organization_id: str) -> None:
        for entry in [e for e in self.entries.values() if e.organization_id == organization_id]:
            self.entries.pop(entry.id, None)
            self.revisions.pop(entry.id, None)
            self.files.pop(entry.id, None)

    async def history(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        entry, _ = self._entry(str(request.path_params["entry"]), account)
        kept = list(reversed(self.revisions.get(entry.id, [])))
        return self.hub._json(ContextRevisionPage(items=tuple(kept[:200])))

    def _hits(self, organization_id: str, channel_id: str | None, asked: str) -> ContextSearchPage:
        """Active pages of the organization and its channels, or of one channel and the
        organization, ranked by how often the words asked appear in them."""
        query = _words(asked)[:20]
        if not query:
            raise self._error(400, "bad_query", "say what to look for in q")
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
        return ContextSearchPage(items=tuple(hits[:HITS]))

    async def search(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        self.hub._member(organization_id, account)
        channel_id = request.query_params.get("channel")
        if channel_id is not None:
            channel, _ = self.hub._channel(channel_id, account)
            if channel.organization_id != organization_id:
                raise self._error(404, "not_found", "channel not found")
        asked = request.query_params.get("q", "")
        return self.hub._json(self._hits(organization_id, channel_id, asked))

    async def channel_search(self, request: Request) -> Response:
        """The same search from a channel's room, which knows its channel, not its organization."""
        account, _, _ = await self.hub._identity(request)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        asked = request.query_params.get("q", "")
        page = self._hits(channel.organization_id, channel.id, asked)
        if request.query_params.get("live") == "1":
            # The channel's connectors are asked too, beside the pages (ADR 0036).
            elsewhere, unreachable = await self.hub.connectors.found(channel.id, account, asked)
            page = page.model_copy(
                update={"elsewhere": tuple(elsewhere), "unreachable": tuple(unreachable)}
            )
        return self.hub._json(page)

    async def brief(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)

        def pinned(channel_id: str | None) -> tuple[ContextEntry, ...]:
            scope = self._scope(channel.organization_id, channel_id)
            active = {e.id: e for e in scope if e.status == ContextStatus.ACTIVE}

            def path(entry: ContextEntry) -> tuple[float, ...]:
                above: list[float] = [entry.position]
                at = active.get(entry.parent_id) if entry.parent_id else None
                while at is not None and len(above) < 50:
                    above.append(at.position)
                    at = active.get(at.parent_id) if at.parent_id else None
                return tuple(reversed(above))

            return tuple(sorted((e for e in active.values() if e.pinned), key=path)[:200])

        return self.hub._json(
            ContextBrief(
                organization_id=channel.organization_id,
                channel_id=channel.id,
                organization=pinned(None),
                channel=pinned(channel.id),
                searched=self.hub.connectors.searched(channel.id),
            )
        )

    async def read(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        entry, _ = self._entry(str(request.path_params["entry"]), account)
        if entry.channel_id is not None:
            self.hub._channel(entry.channel_id, account)
        return self.hub._json(entry)

    def routes(self) -> list[Route]:
        return [
            Route("/v1/orgs/{organization}/context", self.org_context, methods=["GET"]),
            Route("/v1/orgs/{organization}/context", self.create_org_context, methods=["POST"]),
            Route("/v1/orgs/{organization}/context/search", self.search, methods=["GET"]),
            Route("/v1/channels/{channel}/context", self.channel_context, methods=["GET"]),
            Route("/v1/channels/{channel}/context", self.create_channel_context, methods=["POST"]),
            Route("/v1/channels/{channel}/context/brief", self.brief, methods=["GET"]),
            Route("/v1/channels/{channel}/context/search", self.channel_search, methods=["GET"]),
            Route("/v1/context/{entry}", self.read, methods=["GET"]),
            Route("/v1/context/{entry}", self.update_entry, methods=["PATCH"]),
            Route("/v1/context/{entry}", self.delete_entry, methods=["DELETE"]),
            Route("/v1/context/{entry}/history", self.history, methods=["GET"]),
        ]


def _snippet(body: str, query: list[str]) -> str:
    """The stretch of `body` around the first word of the query found in it."""
    low = body.lower()
    at = min((i for i in (low.find(word) for word in query) if i >= 0), default=0)
    start = max(0, at - SNIPPET // 3)
    piece = body[start : start + SNIPPET].strip()
    return ("…" if start > 0 else "") + piece + ("…" if start + SNIPPET < len(body) else "")
