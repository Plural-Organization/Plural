"""A room's connectors (ADR 0030): the tools of the services its channel turned on, and of the
personal ones of people in the room, called through the hub.

The hub keeps every key and makes every call; the host only lists tools and passes calls on, so no
key ever lands on this computer. Only a room shown in a channel has connectors. The list is asked
again every half minute and whenever someone comes in, since a personal connector follows its
owner.
"""

import asyncio
import contextlib
import hashlib
import re
from collections.abc import Callable, Iterable, Mapping
from typing import Final
from urllib.parse import quote

import structlog
from pydantic import JsonValue

from plural.agent.providers.base import ToolSchema
from plural.agent.tools.base import PreparedCall, ToolCtx, ToolError, ToolResult
from plural.agent.tools.truncation import truncate_head
from plural.host.hub import HubRefused, HubUnreachable
from plural.host.hub_admission import account_of
from plural.host.org_context import Forward
from plural.protocol.hub import ConnectorCall, ConnectorResult, ConnectorTool, ConnectorToolPage
from plural.protocol.models import ToolRisk

log = structlog.get_logger(__name__)

REFRESH_S: Final = 30.0
# The hub gives a connector two minutes for one call: it is waited for past that, or an action that
# was carried out would look failed and be tried again.
CALL_TIMEOUT_S: Final = 130.0
MAX_TOOL_NAME: Final = 64
UNSAFE: Final = re.compile(r"[^A-Za-z0-9_-]")

# What the agent is told when the hub refuses, by the hub's code.
REFUSALS: Final = {
    "needs_consent": (
        "Its owner has just been asked to allow their connector in this room. Tell the person who "
        "asked that it waits for their yes in Plural, then try again."
    ),
    "not_yours": (
        "This is someone's personal connector; it answers only requests its owner gave you. Ask "
        "its owner to ask you, or do without it."
    ),
    "declined": "Its owner did not allow their connector in this room. Do without it.",
    "not_enabled": "The channel turned this connector off.",
}


def connector_tool_name(server: str, tool: str) -> str:
    name = f"{server}__{UNSAFE.sub('_', tool)}"
    if len(name) <= MAX_TOOL_NAME:
        return name
    digest = hashlib.sha1(name.encode()).hexdigest()[:6]
    return f"{name[: MAX_TOOL_NAME - 7]}_{digest}"


class HubConnectorTool:
    """A connector's tool as the agent sees it. Like an MCP tool, every call is an exec."""

    def __init__(self, desk: "RoomConnectors", server: str, info: ConnectorTool) -> None:
        self._desk = desk
        self._info = info
        self._server = server
        self._name = connector_tool_name(server, info.name)

    @property
    def name(self) -> str:
        return self._name

    def schema(self) -> ToolSchema:
        whose = (
            f"{self._info.connector} connector of {self._info.owner_account_id}, used only when "
            "they asked"
            if self._info.owner_account_id
            else f"{self._info.connector} connector"
        )
        description = (self._info.description or self._info.name).strip()
        return ToolSchema(
            name=self._name,
            description=f"[{whose}] {description}"[:1024],
            parameters=dict(self._info.input_schema or {"type": "object", "properties": {}}),
        )

    def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall:
        args = dict(raw)
        return PreparedCall(
            name=self._name,
            risk=ToolRisk.EXEC,
            subject=f"{self._info.connector}/{self._info.name}",
            execute=lambda ctx: self._desk.call(self._info, args, ctx),
        )


class RoomConnectors:
    """The connector tools of one room, a source for the tool registry."""

    def __init__(
        self,
        client: Forward,
        room: str,
        channel: Callable[[], str | None] = lambda: None,
        *,
        people: Callable[[], Iterable[str]] = tuple,
        on_change: Callable[[], None] = lambda: None,
    ) -> None:
        self._client = client
        self._room = room
        self._channel = channel
        self._people = people
        self._on_change = on_change
        self._page = ConnectorToolPage(items=())
        self._wake = asyncio.Event()

    def follow(self, channel: Callable[[], str | None]) -> None:
        self._channel = channel

    def nudge(self) -> None:
        """Someone came in or left: their personal connectors come or go with them."""
        self._wake.set()

    def tools(self) -> Iterable[HubConnectorTool]:
        taken: dict[str, int] = {}
        servers: dict[str, str] = {}
        for info in self._page.items:
            server = servers.get(info.connector_id)
            if server is None:
                seen = taken.get(info.connector, 0)
                taken[info.connector] = seen + 1
                server = info.connector if seen == 0 else f"{info.connector}_{seen + 1}"
                servers[info.connector_id] = server
            yield HubConnectorTool(self, server, info)

    async def refresh(self) -> None:
        channel = self._channel()
        people = frozenset(self._people())
        if not channel:
            self._set(ConnectorToolPage(items=()))
            return
        query = f"people={quote(','.join(sorted(people)))}" if people else ""
        try:
            reply = await self._client.forward(
                "GET", f"/v1/channels/{channel}/rooms/{self._room}/connector-tools", query=query
            )
        except (HubUnreachable, HubRefused) as error:
            # The last list stays: a connector on a minute ago is still on.
            log.warning("connectors.not_refreshed", reason=str(error))
            return
        self._set(ConnectorToolPage.model_validate_json(reply))

    def _set(self, page: ConnectorToolPage) -> None:
        changed = page.items != self._page.items
        self._page = page
        if changed:
            self._on_change()

    async def run(self) -> None:
        while True:
            await self.refresh()
            self._wake.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), timeout=REFRESH_S)

    async def call(
        self, info: ConnectorTool, arguments: dict[str, JsonValue], ctx: ToolCtx
    ) -> ToolResult:
        channel = self._channel()
        if not channel:
            raise ToolError("this room is no longer shown in a channel, so it has no connectors")
        initiator = ctx.provenance.initiator_id if ctx.provenance is not None else None
        asked = ConnectorCall(
            connector_id=info.connector_id,
            tool=info.name,
            arguments=arguments,
            on_behalf=account_of(initiator) if initiator else None,
        )
        try:
            reply = await self._client.forward(
                "POST",
                f"/v1/channels/{channel}/rooms/{self._room}/connector-calls",
                asked.model_dump_json().encode(),
                timeout=CALL_TIMEOUT_S,
            )
        except HubRefused as error:
            raise ToolError(REFUSALS.get(error.code, str(error))) from None
        except HubUnreachable as error:
            raise ToolError(f"the hub did not answer: {error}") from None
        result = ConnectorResult.model_validate_json(reply)
        text = truncate_head(result.text) or "(no output)"
        if result.is_error:
            raise ToolError(text)
        return ToolResult(text)
