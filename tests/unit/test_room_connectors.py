"""A room's connectors on the host (ADR 0030): tools listed from the hub, calls passed to it with
who asked, and the hub's refusals told to the agent plainly."""

import asyncio
import json
from collections.abc import Awaitable

import pytest

from plural.agent.tools.base import ToolCtx, ToolError, ToolResult
from plural.host.connectors import RoomConnectors
from plural.host.hub import HubRefused
from plural.protocol.hub import ConnectorTool, ConnectorToolPage
from plural.protocol.models import Origin, Provenance, Role


class FakeHub:
    def __init__(self) -> None:
        self.asked: list[tuple[str, str, str, bytes]] = []
        self.refuse: str | None = None
        self.waits: dict[str, float | None] = {}
        self.page = ConnectorToolPage(
            items=(
                ConnectorTool(
                    connector_id="conn_a", connector="slack", name="read", description="Read"
                ),
                ConnectorTool(
                    connector_id="conn_b",
                    connector="slack",
                    owner_account_id="a_vlad",
                    name="read",
                ),
            )
        )

    async def forward(
        self,
        method: str,
        path: str,
        data: bytes = b"",
        *,
        query: str = "",
        idempotency_key: str | None = None,
        timeout: float | None = None,
    ) -> bytes:
        self.asked.append((method, path, query, data))
        self.waits[method] = timeout
        if method == "GET":
            return self.page.model_dump_json().encode()
        if self.refuse is not None:
            raise HubRefused(409, self.refuse, "no")
        return json.dumps({"text": "three messages", "is_error": False}).encode()


def run(pending: Awaitable[ToolResult]) -> ToolResult:
    async def wait() -> ToolResult:
        return await pending

    return asyncio.run(wait())


def ctx(initiator: str) -> ToolCtx:
    provenance = Provenance(
        initiator_id=initiator, initiator_role=Role.PARTICIPANT, origin=Origin.DIRECT
    )
    return ToolCtx(workspace=None, backend=None, provenance=provenance)  # type: ignore[arg-type]


def test_a_slow_call_is_waited_for_as_long_as_the_hub_waits() -> None:
    hub = FakeHub()
    desk = RoomConnectors(hub, "r_one", lambda: "ch_1")
    asyncio.run(desk.refresh())
    tool = next(iter(desk.tools()))
    run(tool.prepare({}).execute(ctx("acc_a_vlad")))
    # The hub gives the service 120 seconds and answers for it.
    assert (hub.waits["POST"] or 0) > 120
    assert hub.waits["GET"] is None


def test_tools_come_from_the_hub_and_calls_carry_who_asked() -> None:
    hub = FakeHub()
    changed: list[bool] = []
    desk = RoomConnectors(
        hub,
        "r_one",
        lambda: "ch_1",
        people=lambda: ["a_vlad"],
        on_change=lambda: changed.append(True),
    )
    asyncio.run(desk.refresh())
    assert hub.asked[0][:3] == (
        "GET",
        "/v1/channels/ch_1/rooms/r_one/connector-tools",
        "people=a_vlad",
    )
    assert changed == [True]
    # Two connectors of one name stay apart.
    tools = list(desk.tools())
    assert [tool.name for tool in tools] == ["slack__read", "slack_2__read"]
    assert "connector of a_vlad" in tools[1].schema().description

    call = tools[1].prepare({"channel": "general"})
    result = run(call.execute(ctx("p_hub_a_vlad")))
    assert result.content == "three messages"
    sent = json.loads(hub.asked[-1][3])
    assert sent == {
        "connector_id": "conn_b",
        "tool": "read",
        "arguments": {"channel": "general"},
        "on_behalf": "a_vlad",
    }

    # The host's own requests go without a name: the hub knows whose computer asks.
    run(tools[0].prepare({}).execute(ctx("host")))
    assert json.loads(hub.asked[-1][3])["on_behalf"] is None


def test_a_refusal_tells_the_agent_what_to_do() -> None:
    hub = FakeHub()
    desk = RoomConnectors(hub, "r_one", lambda: "ch_1")
    asyncio.run(desk.refresh())
    hub.refuse = "needs_consent"
    tool = list(desk.tools())[1]
    with pytest.raises(ToolError, match="asked to allow"):
        run(tool.prepare({}).execute(ctx("p_hub_a_vlad")))


def test_a_room_out_of_its_channel_has_no_connectors() -> None:
    hub = FakeHub()
    channel: list[str | None] = ["ch_1"]
    desk = RoomConnectors(hub, "r_one", lambda: channel[0])
    asyncio.run(desk.refresh())
    channel[0] = None
    asyncio.run(desk.refresh())
    assert list(desk.tools()) == []
