# pyright: reportPrivateUsage=false
# The connectors half of the fake hub, kept in its own file like the chat and the context: it uses
# the hub's helpers (identity, members, channels, rooms) and the chat's event stream as its own.
"""Connectors on the fake hub (ADR 0030): MCP servers an organization's agents reach through the
hub, with keys that never leave it.

Kept in memory, keys included; the real hub keeps them encrypted. The hub speaks MCP to each
connector itself, so a room's host gets tools and results and never an address's key.
"""

import asyncio
import ipaddress
import re
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, Protocol
from urllib.parse import urlsplit

from pydantic import JsonValue
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from plural.fake_hub.found import read_found
from plural.protocol.hub import (
    ChannelConnectors,
    Connector,
    ConnectorCall,
    ConnectorCallPage,
    ConnectorCallRecord,
    ConnectorConsent,
    ConnectorConsentEvent,
    ConnectorConsentPage,
    ConnectorCreate,
    ConnectorHit,
    ConnectorPage,
    ConnectorResult,
    ConnectorTool,
    ConnectorToolPage,
    ConnectorUpdate,
    EntryStatus,
    OrgMember,
    OrgRole,
    RoomEntry,
    RoomStatus,
)

if TYPE_CHECKING:
    from plural.fake_hub.app import FakeHub

# How long a connector's list of tools is trusted before the hub asks it again.
TOOLS_TTL_S: Final = 60.0
CALL_TIMEOUT_S: Final = 120.0
# How long a search of the context waits for one connector's own search (ADR 0036).
SEARCH_TIMEOUT_S: Final = 8.0
RESULT_CHARS: Final = 100_000
CALLS_KEPT: Final = 5_000


@dataclass(frozen=True, slots=True)
class UpstreamTool:
    name: str
    description: str | None
    input_schema: dict[str, Any]


class UpstreamError(Exception):
    """The connector's server could not be reached or refused."""


class Upstream(Protocol):
    """How the hub speaks to a connector's MCP server. Tests put a fake in its place."""

    async def tools(self, url: str, token: str | None) -> list[UpstreamTool]: ...

    async def call(
        self, url: str, token: str | None, tool: str, arguments: Mapping[str, JsonValue]
    ) -> tuple[str, bool]:
        """The result's text and whether it is an error."""
        ...


class McpUpstream:
    """MCP over streamable HTTP, the key sent as a bearer header."""

    async def _session[T](
        self, url: str, token: str | None, work: Callable[[Any], Awaitable[T]]
    ) -> T:
        import httpx2
        from mcp import Client
        from mcp.client.streamable_http import streamable_http_client

        headers = {"authorization": f"Bearer {token}"} if token else {}
        transport = streamable_http_client(
            url, http_client=httpx2.AsyncClient(headers=headers, timeout=CALL_TIMEOUT_S)
        )
        try:
            async with Client(transport) as client:
                return await asyncio.wait_for(work(client), timeout=CALL_TIMEOUT_S)
        except Exception as error:
            raise UpstreamError(str(error).splitlines()[0][:200] or type(error).__name__) from None

    async def tools(self, url: str, token: str | None) -> list[UpstreamTool]:
        async def listing(client: Any) -> list[UpstreamTool]:
            found: list[UpstreamTool] = []
            cursor: str | None = None
            while True:
                page = await client.list_tools(cursor=cursor)
                found += [
                    UpstreamTool(t.name, t.description, dict(t.input_schema or {}))
                    for t in page.tools
                ]
                cursor = page.next_cursor
                if not cursor:
                    return found

        return await self._session(url, token, listing)

    async def call(
        self, url: str, token: str | None, tool: str, arguments: Mapping[str, JsonValue]
    ) -> tuple[str, bool]:
        import json

        from mcp.types import TextContent

        async def calling(client: Any) -> tuple[str, bool]:
            result = await client.call_tool(tool, dict(arguments))
            parts = [
                block.text if isinstance(block, TextContent) else f"[{block.type}]"
                for block in result.content
            ]
            if not parts and result.structured_content is not None:
                parts.append(json.dumps(result.structured_content, ensure_ascii=False))
            return "\n".join(parts) or "(no output)", bool(result.is_error)

        return await self._session(url, token, calling)


def _admin(member: OrgMember) -> bool:
    return member.role in (OrgRole.OWNER, OrgRole.ADMIN)


def server_of(url: str) -> str:
    """The server of an address without its path and query, which in some services are the key:
    the whole of it is only for whoever may change the connector."""
    scheme, _, rest = url.partition("://")
    host = re.split(r"[/?#]", rest, maxsplit=1)[0].rpartition("@")[2]
    return f"{scheme}://{host or 'unknown'}"


def inside(url: str) -> bool:
    """Whether the address names the hub's own machine or network: the hub would call there for
    whoever added it. A name is judged as written; the real hub also checks where it resolves."""
    host = (urlsplit(url).hostname or "").rstrip(".").lower()
    if not host or host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return not address.is_global


class Connectors:
    """The connectors half of the fake hub; it shares the organizations, channels and rooms of
    `hub`."""

    def __init__(
        self, hub: "FakeHub", upstream: Upstream | None = None, *, private: bool = False
    ) -> None:
        self.hub = hub
        # Whether a connector may be at a private address; only a hub run for development says so.
        self.private = private
        self.upstream: Upstream = upstream or McpUpstream()
        self.connectors: dict[str, Connector] = {}
        self.keys: dict[str, str] = {}
        # channel id -> the organization's connectors turned on there, in the order turned on
        self.enabled: dict[str, list[str]] = {}
        self.calls: list[ConnectorCallRecord] = []
        self.consents: dict[str, ConnectorConsent] = {}
        self._tools: dict[str, tuple[float, list[UpstreamTool]]] = {}

    # -- helpers ---------------------------------------------------------------------------------

    def _error(self, status: int, code: str, message: str) -> Exception:
        from plural.fake_hub.app import FakeHubError

        return FakeHubError(status, code, message)

    def _seen_by(self, connector: Connector, account: str) -> bool:
        """The organization's connectors are listed to its members; a personal one to its owner."""
        return connector.owner_account_id in (None, account)

    def _get(self, connector_id: str, account: str) -> tuple[Connector, OrgMember]:
        connector = self.connectors.get(connector_id)
        if connector is None:
            raise self._error(404, "not_found", "connector not found")
        member = self.hub._member(connector.organization_id, account)
        if not self._seen_by(connector, account):
            raise self._error(404, "not_found", "connector not found")
        return connector, member

    def _host(self, request: Request, account: str, machine: str | None) -> tuple[Any, Any]:
        """The channel and room a call is for; only the room's host asks."""
        channel_id = str(request.path_params["channel"])
        channel, _ = self.hub._channel(channel_id, account)
        room = self.hub._room(channel_id, str(request.path_params["room"]))
        if room.owner_account_id != account or machine != room.host_machine:
            raise self._error(403, "wrong_machine", "only the room's host may ask")
        if channel.archived_at is not None or room.status == RoomStatus.ARCHIVED:
            raise self._error(409, "room_archived", "an archived room calls no connectors")
        return channel, room

    def _in_room(self, room: Any, account: str) -> bool:
        return self.hub._entry(room, account) in (RoomEntry.OWNER, RoomEntry.ALLOWED)

    async def _listing(self, connector: Connector) -> list[UpstreamTool]:
        now = time.monotonic()
        kept = self._tools.get(connector.id)
        if kept is not None and now - kept[0] < TOOLS_TTL_S:
            return kept[1]
        tools = await self.upstream.tools(connector.url, self.keys.get(connector.id))
        self._tools[connector.id] = (now, tools)
        return tools

    def _record(
        self,
        connector: Connector,
        call: ConnectorCall,
        where: tuple[str, str | None, str],
        ok: bool,
    ) -> None:
        channel_id, room_id, account = where
        self.calls.append(
            ConnectorCallRecord(
                id=self.hub._id("ccall"),
                organization_id=connector.organization_id,
                connector_id=connector.id,
                connector=connector.name,
                tool=call.tool,
                channel_id=channel_id,
                room_id=room_id,
                account_id=account,
                on_behalf=call.on_behalf,
                ok=ok,
                at=self.hub.clock(),
            )
        )
        del self.calls[:-CALLS_KEPT]

    def _consent(self, connector: Connector, room: Any, tool: str) -> ConnectorConsent:
        """The owner's answer for this room, asking them when there is none yet."""
        for consent in self.consents.values():
            if consent.connector_id == connector.id and consent.room_id == room.id:
                return consent
        consent = ConnectorConsent(
            id=self.hub._id("ccon"),
            connector_id=connector.id,
            connector=connector.title,
            owner_account_id=connector.owner_account_id or "",
            channel_id=room.channel_id,
            room_id=room.id,
            room_title=room.title,
            tool=tool,
            status=EntryStatus.PENDING,
            asked_at=self.hub.clock(),
        )
        self.consents[consent.id] = consent
        self._tell(consent, connector.organization_id)
        return consent

    def _tell(self, consent: ConnectorConsent, organization_id: str) -> None:
        self.hub.chat.tell(
            organization_id,
            ConnectorConsentEvent(consent=consent),
            frozenset({consent.owner_account_id}),
        )

    def _drop(self, connector_id: str) -> None:
        self.connectors.pop(connector_id, None)
        self.keys.pop(connector_id, None)
        self._tools.pop(connector_id, None)
        for ids in self.enabled.values():
            if connector_id in ids:
                ids.remove(connector_id)
        for consent_id in [c.id for c in self.consents.values() if c.connector_id == connector_id]:
            del self.consents[consent_id]

    def forget_organization(self, organization_id: str) -> None:
        for connector_id in [
            c.id for c in self.connectors.values() if c.organization_id == organization_id
        ]:
            self._drop(connector_id)
        self.calls = [c for c in self.calls if c.organization_id != organization_id]

    def forget_member(self, organization_id: str, account: str) -> None:
        """A person who leaves takes their personal connectors with them."""
        for connector_id in [
            c.id
            for c in self.connectors.values()
            if c.organization_id == organization_id and c.owner_account_id == account
        ]:
            self._drop(connector_id)

    # -- routes ----------------------------------------------------------------------------------

    async def list_connectors(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        me = self.hub._member(organization_id, account)
        items = tuple(
            c
            if _admin(me) or c.owner_account_id is not None
            else c.model_copy(update={"url": server_of(c.url)})
            for c in self.connectors.values()
            if c.organization_id == organization_id and self._seen_by(c, account)
        )
        return self.hub._json(ConnectorPage(items=items))

    async def add_connector(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        member = self.hub._member(organization_id, account)
        asked = await self.hub._body(request, ConnectorCreate)
        if not asked.personal and not _admin(member):
            raise self._error(
                403, "forbidden", "only owners and admins add the organization's connectors"
            )
        if not self.private and inside(asked.url):
            raise self._error(
                422, "private_address", "a connector must be at a public address, not this network"
            )
        owner = account if asked.personal else None
        if any(
            c.organization_id == organization_id
            and c.owner_account_id == owner
            and c.name == asked.name
            for c in self.connectors.values()
        ):
            raise self._error(409, "name_taken", "a connector already has that name")
        connector = Connector(
            id=self.hub._id("conn"),
            organization_id=organization_id,
            name=asked.name,
            title=asked.title,
            url=asked.url,
            owner_account_id=owner,
            has_token=asked.token is not None,
            search=asked.search,
            created_by=account,
            created_at=self.hub.clock(),
        )
        self.connectors[connector.id] = connector
        if asked.token is not None:
            self.keys[connector.id] = asked.token
        return self.hub._json(connector, 201)

    async def update_connector(self, request: Request) -> Response:
        """Says which of its tools searches; whoever may remove it may say so."""
        account, _, _ = await self.hub._identity(request)
        connector, member = self._get(str(request.path_params["connector"]), account)
        if connector.owner_account_id is None and not _admin(member):
            raise self._error(
                403, "forbidden", "only owners and admins change the organization's connectors"
            )
        asked = await self.hub._body(request, ConnectorUpdate)
        if "search" in asked.model_fields_set:
            connector = connector.model_copy(update={"search": asked.search})
            self.connectors[connector.id] = connector
        return self.hub._json(connector)

    @staticmethod
    def in_search(connector: Connector, tool: str) -> bool:
        """Whether `context_search` already asks this tool. Then an agent is not given it apart:
        offered both, it searches the one service and misses the others and the pages (ADR
        0036). A personal connector's tools are all given: a search never asks it."""
        search = connector.search
        return connector.owner_account_id is None and search is not None and search.tool == tool

    def searched(self, channel_id: str) -> tuple[str, ...]:
        """The titles of the channel's connectors a search of the context asks."""
        return tuple(
            self.connectors[connector_id].title
            for connector_id in self.enabled.get(channel_id, [])
            if self.connectors[connector_id].search is not None
        )

    async def found(
        self, channel_id: str, account: str, asked: str
    ) -> tuple[list[ConnectorHit], list[str]]:
        """What the channel's connectors find for a question, each asked at once with a time of
        its own, and the ones that did not answer. A personal connector is never asked: it
        answers only its owner, in a room they allowed."""
        chosen = [
            self.connectors[connector_id]
            for connector_id in self.enabled.get(channel_id, [])
            if self.connectors[connector_id].search is not None
        ]

        async def ask(connector: Connector) -> list[ConnectorHit] | None:
            search = connector.search
            assert search is not None
            call = ConnectorCall(
                connector_id=connector.id,
                tool=search.tool,
                arguments={search.argument: asked},
                on_behalf=account,
            )
            where = (channel_id, None, account)
            try:
                text, is_error = await asyncio.wait_for(
                    self.upstream.call(
                        connector.url, self.keys.get(connector.id), search.tool, call.arguments
                    ),
                    timeout=SEARCH_TIMEOUT_S,
                )
            except (UpstreamError, TimeoutError):
                self._record(connector, call, where, ok=False)
                return None
            self._record(connector, call, where, ok=not is_error)
            if is_error:
                return None
            return [
                ConnectorHit(
                    connector_id=connector.id,
                    connector=connector.name,
                    title=item.title or connector.title,
                    snippet=item.snippet,
                    link=item.link,
                )
                for item in read_found(text)
            ]

        answers = await asyncio.gather(*(ask(connector) for connector in chosen))
        hits = [hit for answer in answers if answer is not None for hit in answer]
        unreachable = [
            connector.id
            for connector, answer in zip(chosen, answers, strict=True)
            if answer is None
        ]
        return hits, unreachable

    async def remove_connector(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        connector, member = self._get(str(request.path_params["connector"]), account)
        if connector.owner_account_id is None and not _admin(member):
            raise self._error(
                403, "forbidden", "only owners and admins remove the organization's connectors"
            )
        self._drop(connector.id)
        return Response(status_code=204)

    async def channel_connectors(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        on = tuple(self.enabled.get(channel.id, []))
        return self.hub._json(ChannelConnectors(channel_id=channel.id, connectors=on))

    async def _switch(self, request: Request, *, on: bool) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, member = self.hub._channel(str(request.path_params["channel"]), account)
        if not _admin(member) and channel.created_by != account:
            raise self._error(
                403, "forbidden", "only the channel's creator or an admin turns connectors on"
            )
        if channel.archived_at is not None:
            raise self._error(409, "channel_archived", "an archived channel is read-only")
        connector = self.connectors.get(str(request.path_params["connector"]))
        if (
            connector is None
            or connector.organization_id != channel.organization_id
            or connector.owner_account_id is not None
        ):
            raise self._error(404, "not_found", "the organization has no such connector")
        ids = self.enabled.setdefault(channel.id, [])
        if on and connector.id not in ids:
            ids.append(connector.id)
        if not on and connector.id in ids:
            ids.remove(connector.id)
        return self.hub._json(ChannelConnectors(channel_id=channel.id, connectors=tuple(ids)))

    async def turn_on(self, request: Request) -> Response:
        return await self._switch(request, on=True)

    async def turn_off(self, request: Request) -> Response:
        return await self._switch(request, on=False)

    async def room_tools(self, request: Request) -> Response:
        """The tools of the channel's connectors, and of the personal ones of the people the host
        says are in the room and who may be."""
        account, _, machine = await self.hub._identity(request)
        channel, room = self._host(request, account, machine)
        people = {p for p in request.query_params.get("people", "").split(",") if p} | {account}
        chosen = [
            self.connectors[i] for i in self.enabled.get(channel.id, []) if i in self.connectors
        ]
        chosen += [
            c
            for c in self.connectors.values()
            if c.organization_id == channel.organization_id
            and c.owner_account_id in people
            and self._in_room(room, c.owner_account_id)
        ]
        listings = await asyncio.gather(*(self._listing(c) for c in chosen), return_exceptions=True)
        items: list[ConnectorTool] = []
        unreachable: list[str] = []
        for connector, listing in zip(chosen, listings, strict=True):
            if isinstance(listing, BaseException):
                unreachable.append(connector.id)
                continue
            items += [
                ConnectorTool(
                    connector_id=connector.id,
                    connector=connector.name,
                    owner_account_id=connector.owner_account_id,
                    name=tool.name,
                    description=(tool.description or "")[:4096] or None,
                    input_schema=tool.input_schema,
                )
                for tool in listing
                if not self.in_search(connector, tool.name)
            ]
        return self.hub._json(ConnectorToolPage(items=tuple(items), unreachable=tuple(unreachable)))

    async def call(self, request: Request) -> Response:
        account, _, machine = await self.hub._identity(request)
        channel, room = self._host(request, account, machine)
        asked = await self.hub._body(request, ConnectorCall)
        connector = self.connectors.get(asked.connector_id)
        if connector is None or connector.organization_id != channel.organization_id:
            raise self._error(404, "not_found", "connector not found")
        where = (channel.id, room.id, account)
        # A task the room's own host gave is the host's.
        asked = asked.model_copy(update={"on_behalf": asked.on_behalf or account})
        owner = connector.owner_account_id
        if owner is None:
            if connector.id not in self.enabled.get(channel.id, []):
                raise self._error(403, "not_enabled", "this channel has not turned it on")
        else:
            # Someone else's account is never used for you, whoever runs the room.
            if asked.on_behalf != owner:
                self._record(connector, asked, where, ok=False)
                raise self._error(
                    403, "not_yours", "a personal connector answers only its owner's requests"
                )
            if not self._in_room(room, owner):
                raise self._error(403, "not_allowed", "its owner may not come into this room")
            consent = self._consent(connector, room, asked.tool)
            if consent.status == EntryStatus.PENDING:
                raise self._error(
                    409,
                    "needs_consent",
                    "its owner has been asked to allow it in this room; try again once they do",
                )
            if consent.status == EntryStatus.DECLINED:
                raise self._error(403, "declined", "its owner did not allow it in this room")
        try:
            text, is_error = await self.upstream.call(
                connector.url, self.keys.get(connector.id), asked.tool, asked.arguments
            )
        except UpstreamError as error:
            self._record(connector, asked, where, ok=False)
            raise self._error(502, "connector_failed", f"{connector.title}: {error}") from None
        self._record(connector, asked, where, ok=not is_error)
        return self.hub._json(ConnectorResult(text=text[:RESULT_CHARS], is_error=is_error))

    async def call_log(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        if not _admin(self.hub._member(organization_id, account)):
            raise self._error(403, "forbidden", "only owners and admins read the call log")
        mine = [c for c in reversed(self.calls) if c.organization_id == organization_id]
        try:
            start = int(request.query_params.get("cursor", "0"))
        except ValueError:
            raise self._error(400, "bad_page", "the cursor is not valid") from None
        shown = mine[start : start + 100]
        cursor = str(start + 100) if len(mine) > start + 100 else None
        return self.hub._json(ConnectorCallPage(items=tuple(shown), next_cursor=cursor))

    async def my_consents(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        self.hub._member(organization_id, account)
        items = tuple(
            c
            for c in self.consents.values()
            if c.owner_account_id == account
            and self.connectors[c.connector_id].organization_id == organization_id
        )
        return self.hub._json(ConnectorConsentPage(items=items))

    async def _answer(self, request: Request, status: EntryStatus) -> Response:
        account, _, _ = await self.hub._identity(request)
        consent = self.consents.get(str(request.path_params["consent"]))
        if consent is None or consent.owner_account_id != account:
            raise self._error(404, "not_found", "no such request")
        connector = self.connectors[consent.connector_id]
        consent = consent.model_copy(update={"status": status, "decided_at": self.hub.clock()})
        self.consents[consent.id] = consent
        self._tell(consent, connector.organization_id)
        return self.hub._json(consent)

    async def allow(self, request: Request) -> Response:
        return await self._answer(request, EntryStatus.ALLOWED)

    async def decline(self, request: Request) -> Response:
        return await self._answer(request, EntryStatus.DECLINED)

    def routes(self) -> list[Route]:
        room = "/v1/channels/{channel}/rooms/{room}"
        return [
            Route("/v1/orgs/{organization}/connectors", self.list_connectors, methods=["GET"]),
            Route("/v1/orgs/{organization}/connectors", self.add_connector, methods=["POST"]),
            Route("/v1/connectors/{connector}", self.remove_connector, methods=["DELETE"]),
            Route("/v1/connectors/{connector}", self.update_connector, methods=["PATCH"]),
            Route("/v1/channels/{channel}/connectors", self.channel_connectors, methods=["GET"]),
            Route("/v1/channels/{channel}/connectors/{connector}", self.turn_on, methods=["PUT"]),
            Route(
                "/v1/channels/{channel}/connectors/{connector}", self.turn_off, methods=["DELETE"]
            ),
            Route(f"{room}/connector-tools", self.room_tools, methods=["GET"]),
            Route(f"{room}/connector-calls", self.call, methods=["POST"]),
            Route("/v1/orgs/{organization}/connector-calls", self.call_log, methods=["GET"]),
            Route("/v1/orgs/{organization}/connector-consents", self.my_consents, methods=["GET"]),
            Route("/v1/connector-consents/{consent}", self.allow, methods=["PUT"]),
            Route("/v1/connector-consents/{consent}", self.decline, methods=["DELETE"]),
        ]
