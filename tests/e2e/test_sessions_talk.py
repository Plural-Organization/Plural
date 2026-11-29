import asyncio
from collections.abc import AsyncGenerator
from contextlib import suppress
from pathlib import Path

import pytest

from plural.client.reconnect import JoinLink, SessionClient
from plural.host import team_presence
from plural.host.bootstrap import Host, build_host
from plural.host.config import HostSettings
from plural.host.team_presence import TeamPresence
from plural.protocol.commands import (
    ApprovalRespond,
    BriefingSharingSet,
    PeerDecide,
    PermissionModeSet,
    PromptSubmit,
)
from plural.protocol.events import (
    ApprovalRequested,
    PeerAsked,
    PromptAccepted,
    RunEnded,
    SessionWelcome,
    ToolEnded,
    ToolOutput,
)
from plural.protocol.models import ApprovalDecision, BriefingSharing, PermissionMode
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import CLIENT, RelayServer, Watcher, free_port
from tests.e2e.team_support import Member, two_members


@pytest.fixture
async def relay(tmp_path: Path) -> AsyncGenerator[RelayServer]:
    server = RelayServer(teams=tmp_path / "relay" / "teams.db")
    await server.start()
    yield server
    await server.stop()


async def team_host(
    relay: RelayServer, member: Member, root: Path, repo: str, room: str, provider: FakeProvider
) -> tuple[Host, list[asyncio.Task[None]]]:
    workspace = root / repo
    workspace.mkdir(parents=True)
    settings = HostSettings(
        workspace=workspace,
        data_dir=member.root / "data",
        room=room,
        port=free_port(),
        relay_url=relay.url,
        provider="fake",
        team=True,
    )
    host = await build_host(settings, provider=provider)
    tasks = [
        asyncio.create_task(host.serve()),
        asyncio.create_task(TeamPresence(host, settings, member.store).run()),
    ]
    return host, tasks


async def owner_of(host: Host, name: str) -> Watcher:
    watcher = Watcher(SessionClient(JoinLink.parse(host.host_link), name=name, client=CLIENT))
    await watcher.next(SessionWelcome)
    return watcher


async def listed(member: Member, room: str) -> None:
    client = await member.client()
    async with asyncio.timeout(10):
        while room not in [card.room for card in (await client.sessions()).sessions]:
            await asyncio.sleep(0.05)


async def stop(hosts: list[tuple[Host, list[asyncio.Task[None]]]], watchers: list[Watcher]) -> None:
    for watcher in watchers:
        await watcher.stop()
    for host, tasks in hosts:
        for task in tasks:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
        await host.close()


async def test_the_frontend_session_asks_the_backend_session(
    relay: RelayServer, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(team_presence, "POLL_S", 0.05)
    vlad, alia = await two_members(relay, tmp_path)
    backend = FakeProvider([reply("POST /orders takes items and total; it answers 201.")])
    frontend = FakeProvider(
        [
            use_tool(
                "ask_session", "c1", session="vlad/backend", request="What does POST /orders take?"
            ),
            reply("Their backend says items and total."),
        ]
    )
    back = await team_host(relay, vlad, tmp_path / "vlad", "backend", "r_back", backend)
    front = await team_host(relay, alia, tmp_path / "alia", "frontend", "r_front", frontend)
    vlad_owner = await owner_of(back[0], "vlad")
    alia_owner = await owner_of(front[0], "alia")
    try:
        await listed(alia, "r_back")
        await alia_owner.client.send(PromptSubmit(text="wire the order form to the API"))
        approval = (await alia_owner.next(ApprovalRequested)).approval
        assert approval.call.name == "ask_session"
        await alia_owner.client.send(
            ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
        )

        asked = (await vlad_owner.next(PeerAsked)).request
        assert (asked.name, asked.from_repo, asked.text) == (
            "alia",
            "frontend",
            "What does POST /orders take?",
        )
        await vlad_owner.client.send(PeerDecide(request_id=asked.id, allow=True))
        prompt = await vlad_owner.next(PromptAccepted)
        assert prompt.via == "session"
        assert "What does POST /orders take?" in prompt.text

        ended = await alia_owner.next(ToolEnded, timeout=15)
        assert ended.ok, ended.output
        assert "POST /orders takes items and total" in ended.output
        live = "".join(event.chunk for event in alia_owner.events if isinstance(event, ToolOutput))
        assert "vlad let it in" in live
        await alia_owner.next(RunEnded)
    finally:
        await stop([front, back], [vlad_owner, alia_owner])


async def test_a_session_that_takes_no_asks_refuses_them(
    relay: RelayServer, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(team_presence, "POLL_S", 0.05)
    vlad, alia = await two_members(relay, tmp_path)
    frontend = FakeProvider(
        [use_tool("ask_session", "c1", session="vlad/backend", request="hi"), reply("ok")]
    )
    back = await team_host(relay, vlad, tmp_path / "vlad", "backend", "r_back", FakeProvider([]))
    front = await team_host(relay, alia, tmp_path / "alia", "frontend", "r_front", frontend)
    vlad_owner = await owner_of(back[0], "vlad")
    alia_owner = await owner_of(front[0], "alia")
    try:
        await vlad_owner.client.send(BriefingSharingSet(mode=BriefingSharing.OFF))
        await listed(alia, "r_back")
        await alia_owner.client.send(PromptSubmit(text="ask the backend"))
        approval = (await alia_owner.next(ApprovalRequested)).approval
        await alia_owner.client.send(
            ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
        )
        ended = await alia_owner.next(ToolEnded, timeout=15)
        assert not ended.ok
        assert "does not take asks" in ended.output
    finally:
        await stop([front, back], [vlad_owner, alia_owner])


async def test_in_danger_mode_the_host_lets_a_teammates_ask_in_itself(
    relay: RelayServer, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(team_presence, "POLL_S", 0.05)
    vlad, alia = await two_members(relay, tmp_path)
    backend = FakeProvider([reply("201.")])
    frontend = FakeProvider(
        [use_tool("ask_session", "c1", session="vlad/backend", request="hi"), reply("ok")]
    )
    back = await team_host(relay, vlad, tmp_path / "vlad", "backend", "r_back", backend)
    front = await team_host(relay, alia, tmp_path / "alia", "frontend", "r_front", frontend)
    vlad_owner = await owner_of(back[0], "vlad")
    alia_owner = await owner_of(front[0], "alia")
    try:
        # Team sharing would let the ask straight in; danger mode would then ask nothing more.
        await vlad_owner.client.send(BriefingSharingSet(mode=BriefingSharing.TEAM))
        await vlad_owner.client.send(PermissionModeSet(mode=PermissionMode.DANGER))
        await listed(alia, "r_back")
        await alia_owner.client.send(PromptSubmit(text="ask the backend"))
        approval = (await alia_owner.next(ApprovalRequested)).approval
        await alia_owner.client.send(
            ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
        )
        asked = (await vlad_owner.next(PeerAsked)).request
        assert not any(isinstance(event, PromptAccepted) for event in vlad_owner.events)
        # Still open: an ask that was let in by itself would be gone and this would be refused.
        await vlad_owner.client.send(PeerDecide(request_id=asked.id, allow=True))
        prompt = await vlad_owner.next(PromptAccepted)
        assert prompt.via == "session"
    finally:
        await stop([front, back], [vlad_owner, alia_owner])
