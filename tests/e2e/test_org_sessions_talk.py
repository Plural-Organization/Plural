"""`ask_session` between two rooms of one organization (ADR 0032): the fake hub lists them and
gives the pass, and the ask goes over a real relay as the hub's member."""

import asyncio
from collections.abc import AsyncGenerator, Iterator
from contextlib import suppress
from pathlib import Path

import pytest

from plural.client.reconnect import JoinLink, SessionClient
from plural.host import hub as hub_module
from plural.host import org_sessions
from plural.host.bootstrap import Host, build_host
from plural.host.config import HostSettings
from plural.protocol.commands import (
    ApprovalRespond,
    BriefingSharingSet,
    PeerDecide,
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
from plural.protocol.models import ApprovalDecision, BriefingSharing
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import CLIENT, RelayServer, Watcher
from tests.integration.test_hub_host import Hub, serving, sign_in
from tests.ports import free_port


@pytest.fixture
async def relay() -> AsyncGenerator[RelayServer]:
    server = RelayServer()
    await server.start()
    yield server
    await server.stop()


@pytest.fixture
def hub(relay: RelayServer, monkeypatch: pytest.MonkeyPatch) -> Iterator[Hub]:
    # A host never shows a loopback address on the hub; this relay has no other.
    monkeypatch.setattr(hub_module, "public_address", str)
    with serving(relays=(relay.url,)) as served:
        invite = served.direct.post(
            f"/v1/orgs/{served.org}/invites",
            headers={"x-plural-fake-account": "a_dev"},
            json={"billing_role": "contributor"},
        ).json()["code"]
        accepted = served.direct.post(
            f"/v1/invites/{invite}/accept",
            headers={"x-plural-fake-account": "a_mem"},
            json={"name": "Mem"},
        )
        assert accepted.status_code == 200, accepted.text
        yield served


async def shown_host(
    relay: RelayServer, hub: Hub, root: Path, account: str, repo: str, provider: FakeProvider
) -> tuple[Host, asyncio.Task[None]]:
    workspace = root / repo
    workspace.mkdir(parents=True)
    sign_in(root / "data", hub.url, account)
    settings = HostSettings(
        workspace=workspace,
        data_dir=root / "data",
        port=free_port(),
        relay_url=relay.url,
        channel=hub.channel,
        provider="fake",
    )
    host = await build_host(settings, provider=provider)
    assert host.shown is not None
    await host.shown.step()
    return host, asyncio.create_task(host.serve())


async def owner_of(host: Host) -> Watcher:
    watcher = Watcher(SessionClient(JoinLink.parse(host.host_link), name="owner", client=CLIENT))
    await watcher.next(SessionWelcome)
    return watcher


async def stop(hosts: list[tuple[Host, asyncio.Task[None]]], watchers: list[Watcher]) -> None:
    for watcher in watchers:
        await watcher.stop()
    for host, task in hosts:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task
        await host.close()


async def ask_through(owner: Watcher) -> None:
    await owner.client.send(PromptSubmit(text="wire the order form to the API"))
    approval = (await owner.next(ApprovalRequested)).approval
    assert approval.call.name == "ask_session"
    await owner.client.send(
        ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
    )


@pytest.fixture
def no_inbox(monkeypatch: pytest.MonkeyPatch) -> None:
    """A hub that has no inbox: the ask goes to the room itself, as before the inbox."""

    async def none(*_: object) -> None:
        return None

    monkeypatch.setattr(org_sessions.OrgSessions, "_ask_through_inbox", none)


async def test_the_ask_waits_in_the_owners_inbox_and_comes_back_as_their_answer(
    relay: RelayServer, hub: Hub, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(org_sessions, "INBOX_FIRST_POLL_S", 0.05)
    frontend = FakeProvider(
        [
            use_tool(
                "ask_session", "c1", session="a_dev/backend", request="What does POST /orders take?"
            ),
            reply("Their backend says items and total."),
        ]
    )
    back = await shown_host(relay, hub, tmp_path / "dev", "a_dev", "backend", FakeProvider([]))
    front = await shown_host(relay, hub, tmp_path / "mem", "a_mem", "frontend", frontend)
    dev, mem = await owner_of(back[0]), await owner_of(front[0])
    try:
        await ask_through(mem)
        dev_headers = {"x-plural-fake-account": "a_dev"}
        items: list[dict[str, str]] = []
        for _ in range(300):
            items = hub.direct.get("/v1/inbox", headers=dev_headers).json()["items"]
            if items:
                break
            await asyncio.sleep(0.05)
        (item,) = items
        assert (item["kind"], item["from_account"], item["to_room"]) == (
            "ask",
            "a_mem",
            back[0].room,
        )
        # Nothing was let into the backend's room: the person has not chosen.
        assert not any(isinstance(event, PeerAsked) for event in dev.events)
        answered = hub.direct.post(
            f"/v1/inbox/items/{item['id']}/actions",
            headers={**dev_headers, "idempotency-key": "answer-key-1"},
            json={"verb": "answer", "text": "items and total; it answers 201."},
        )
        assert answered.status_code == 200, answered.text
        ended = await mem.next(ToolEnded, timeout=15)
        assert ended.ok, ended.output
        assert "items and total; it answers 201." in ended.output
        await mem.next(RunEnded)
    finally:
        await stop([front, back], [dev, mem])


async def test_the_frontend_room_asks_the_backend_room_of_its_organization(
    relay: RelayServer, hub: Hub, tmp_path: Path, no_inbox: None
) -> None:
    backend = FakeProvider([reply("POST /orders takes items and total; it answers 201.")])
    frontend = FakeProvider(
        [
            use_tool(
                "ask_session", "c1", session="a_dev/backend", request="What does POST /orders take?"
            ),
            reply("Their backend says items and total."),
        ]
    )
    back = await shown_host(relay, hub, tmp_path / "dev", "a_dev", "backend", backend)
    front = await shown_host(relay, hub, tmp_path / "mem", "a_mem", "frontend", frontend)
    dev, mem = await owner_of(back[0]), await owner_of(front[0])
    try:
        await ask_through(mem)
        # The backend's host is asked; the asker came in as the hub's member, by name.
        asked = (await dev.next(PeerAsked, timeout=15)).request
        assert (asked.name, asked.from_repo, asked.text) == (
            "Mem",
            "frontend",
            "What does POST /orders take?",
        )
        assert asked.participant_id == "p_hub_a_mem"
        await dev.client.send(PeerDecide(request_id=asked.id, allow=True))
        prompt = await dev.next(PromptAccepted)
        assert prompt.via == "session"

        ended = await mem.next(ToolEnded, timeout=15)
        assert ended.ok, ended.output
        assert "POST /orders takes items and total" in ended.output
        live = "".join(event.chunk for event in mem.events if isinstance(event, ToolOutput))
        assert "a_dev let it in" in live
        await mem.next(RunEnded)
    finally:
        await stop([front, back], [dev, mem])


async def test_a_room_that_takes_no_asks_refuses_the_organizations(
    relay: RelayServer, hub: Hub, tmp_path: Path, no_inbox: None
) -> None:
    frontend = FakeProvider(
        [use_tool("ask_session", "c1", session="a_dev/backend", request="hi"), reply("ok")]
    )
    back = await shown_host(relay, hub, tmp_path / "dev", "a_dev", "backend", FakeProvider([]))
    front = await shown_host(relay, hub, tmp_path / "mem", "a_mem", "frontend", frontend)
    dev, mem = await owner_of(back[0]), await owner_of(front[0])
    try:
        await dev.client.send(BriefingSharingSet(mode=BriefingSharing.OFF))
        await ask_through(mem)
        ended = await mem.next(ToolEnded, timeout=15)
        assert not ended.ok
        assert "does not take asks" in ended.output
    finally:
        await stop([front, back], [dev, mem])
