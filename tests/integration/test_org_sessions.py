"""Which rooms a room's agent may ask (ADR 0032): the rooms of its organization, read from the fake
hub as the room's owner."""

import asyncio
from datetime import UTC, datetime
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_hub_host import Hub

from plural.agent.tools.extra.sessions import NoAnswer
from plural.client.reconnect import SessionClient
from plural.host import org_sessions
from plural.host.hub import HubRefused
from plural.host.org_sessions import OrgSessions
from plural.protocol.commands import HubProof
from plural.protocol.hub import RoomPass
from plural.protocol.remote import machine_id
from plural.security.tokens import TokenSigner

RELAY = "wss://relay.test"


class Direct:
    """The hub as one account's computer sees it, without a network."""

    def __init__(self, hub: Hub, account: str) -> None:
        self.hub = hub
        self.account = account

    async def forward(
        self,
        method: str,
        path: str,
        data: bytes = b"",
        *,
        query: str = "",
        idempotency_key: str | None = None,
    ) -> bytes:
        reply = self.hub.direct.request(
            method,
            f"{path}?{query}" if query else path,
            headers={
                "x-plural-fake-account": self.account,
                **({"idempotency-key": idempotency_key} if idempotency_key else {}),
            },
            content=data,
        )
        if reply.status_code >= 300:
            raise HubRefused(reply.status_code, reply.json().get("code", "x"), reply.text)
        return reply.content

    async def room_pass(self, channel: str, room: str) -> RoomPass:
        raise AssertionError("listing asks for no pass")

    def join_proof(self, room_pass: str, url: str, room: str) -> HubProof:
        raise AssertionError("listing joins nothing")


def headers(account: str, **more: str) -> dict[str, str]:
    return {"x-plural-fake-account": account, **more}


def publish(hub: Hub, account: str, channel: str, room: str, **body: Any) -> None:
    machine = "m_" + account.removeprefix("a_")
    sent = {"host_machine": machine, "status": "idle", "url": f"{RELAY}/{room}", **body}
    reply = hub.direct.put(
        f"/v1/channels/{channel}/rooms/{room}",
        headers=headers(account, **{"x-plural-fake-machine": machine}),
        json=sent,
    )
    assert reply.status_code in (200, 201), reply.text


def join(hub: Hub, organization: str, owner: str, account: str) -> None:
    invite = hub.direct.post(
        f"/v1/orgs/{organization}/invites",
        headers=headers(owner),
        json={"billing_role": "contributor"},
    ).json()["code"]
    accepted = hub.direct.post(
        f"/v1/invites/{invite}/accept", headers=headers(account), json={"name": account}
    )
    assert accepted.status_code == 200, accepted.text


async def test_the_agent_finds_the_rooms_its_owner_could_open_in_its_organization() -> None:
    hub = Hub(relays=(RELAY,))
    join(hub, hub.org, "a_dev", "a_mem")
    design = hub.direct.post(
        f"/v1/orgs/{hub.org}/channels", headers=headers("a_dev"), json={"name": "design"}
    ).json()["id"]
    publish(hub, "a_mem", hub.channel, "r_front", repo="frontend")
    publish(hub, "a_dev", hub.channel, "r_back", repo="backend", status="running")
    publish(hub, "a_dev", design, "r_design", title="Mockups")
    publish(hub, "a_dev", hub.channel, "r_gone", repo="old", status="offline")
    publish(hub, "a_dev", hub.channel, "r_nowhere", repo="laptop", url=None)
    publish(hub, "a_dev", hub.channel, "r_closed", repo="secret", visibility="private")
    # Another organization's room is never offered, though the same person is in both.
    other = hub.direct.post("/v1/orgs", headers=headers("a_x"), json={"name": "Other"})
    other_org = other.json()["organization"]["id"]
    join(hub, other_org, "a_x", "a_mem")
    elsewhere = hub.direct.post(
        f"/v1/orgs/{other_org}/channels", headers=headers("a_x"), json={"name": "x"}
    ).json()["id"]
    publish(hub, "a_x", elsewhere, "r_other", repo="other")

    sessions = OrgSessions(
        Direct(hub, "a_mem"), room="r_front", repo=lambda: "frontend", channel=lambda: hub.channel
    )
    found = {(s.label, s.status, s.title) for s in await sessions.refresh()}
    assert found == {("a_dev/backend", "running", None), ("a_dev/Mockups", "idle", "Mockups")}
    assert sessions.known_now() == await sessions.refresh()


async def test_a_room_shown_in_no_channel_has_nobody_to_ask() -> None:
    hub = Hub(relays=(RELAY,))
    publish(hub, "a_dev", hub.channel, "r_back", repo="backend")
    shown: list[str | None] = [hub.channel]
    sessions = OrgSessions(Direct(hub, "a_dev"), room="r_front", repo=lambda: None)
    sessions.follow(lambda: shown[0])
    assert [s.label for s in await sessions.refresh()] == ["a_dev/backend"]
    shown[0] = None
    assert await sessions.refresh() == ()


async def test_ones_own_session_is_asked_directly_not_through_the_inbox() -> None:
    # The hub keeps nobody's inbox for themselves: an ask to oneself would be refused.
    hub = Hub(relays=(RELAY,))
    join(hub, hub.org, "a_dev", "a_mem")
    publish(hub, "a_dev", hub.channel, "r_mine", repo="backend")
    publish(hub, "a_mem", hub.channel, "r_theirs", repo="frontend")
    sessions = OrgSessions(
        Direct(hub, "a_dev"), room="r_here", repo=lambda: None, channel=lambda: hub.channel
    )
    owners = {s.room: s.owner_account for s in await sessions.refresh()}
    assert owners == {"r_mine": "", "r_theirs": "a_mem"}


def asked_room(hub: Hub) -> tuple[OrgSessions, Any]:
    join(hub, hub.org, "a_dev", "a_mem")
    publish(hub, "a_dev", hub.channel, "r_back", repo="backend")
    sessions = OrgSessions(
        Direct(hub, "a_mem"), room="r_front", repo=lambda: "frontend", channel=lambda: hub.channel
    )
    return sessions, hub.direct


def owners_inbox(direct: Any) -> list[dict[str, Any]]:
    return direct.get("/v1/inbox", headers=headers("a_dev")).json()["items"]


async def test_an_ask_waits_in_the_owners_inbox_for_what_they_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(org_sessions, "INBOX_FIRST_POLL_S", 0.01)
    hub = Hub(relays=(RELAY,))
    sessions, direct = asked_room(hub)
    (back,) = await sessions.refresh()
    said: list[str] = []
    waiting = asyncio.ensure_future(
        sessions.ask(back, "what does /v1/pay return?", said.append, asyncio.Event())
    )
    while not owners_inbox(direct):
        await asyncio.sleep(0.01)
    (item,) = owners_inbox(direct)
    # It is a question for that room, and nothing has been let in anywhere.
    assert (item["kind"], item["to_room"], item["from_room"]) == ("ask", "r_back", "r_front")
    assert not waiting.done()
    answered = direct.post(
        f"/v1/inbox/items/{item['id']}/actions",
        headers=headers("a_dev", **{"idempotency-key": "answer-key-1"}),
        json={"verb": "answer", "text": "a receipt with an id"},
    )
    assert answered.status_code == 200, answered.text
    assert await asyncio.wait_for(waiting, 5) == "a receipt with an id"
    assert any("inbox" in line for line in said)


async def test_stopping_the_run_takes_the_ask_back(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(org_sessions, "INBOX_FIRST_POLL_S", 0.01)
    hub = Hub(relays=(RELAY,))
    sessions, direct = asked_room(hub)
    (back,) = await sessions.refresh()
    stop = asyncio.Event()
    waiting = asyncio.ensure_future(sessions.ask(back, "hello?", lambda _: None, stop))
    while not owners_inbox(direct):
        await asyncio.sleep(0.01)
    stop.set()
    with pytest.raises(NoAnswer, match="stopped"):
        await asyncio.wait_for(waiting, 5)
    assert [i["state"] for i in owners_inbox(direct)] == ["withdrawn"]


async def test_a_person_who_has_not_answered_leaves_the_ask_in_their_inbox(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(org_sessions, "INBOX_FIRST_POLL_S", 0.01)
    monkeypatch.setattr(org_sessions, "INBOX_WAIT_S", 0.05)
    hub = Hub(relays=(RELAY,))
    sessions, direct = asked_room(hub)
    (back,) = await sessions.refresh()
    with pytest.raises(NoAnswer, match="stays in their inbox"):
        await sessions.ask(back, "hello?", lambda _: None, asyncio.Event())
    assert len(owners_inbox(direct)) == 1


async def test_a_hub_without_an_inbox_gets_the_ask_in_the_room_as_before() -> None:
    hub = Hub(relays=(RELAY,))
    sessions, _ = asked_room(hub)
    (back,) = await sessions.refresh()

    class NoInbox(Direct):
        async def forward(self, method: str, path: str, *args: Any, **more: Any) -> bytes:
            if path.startswith("/v1/inbox"):
                raise HubRefused(404, "no_route", "not here")
            return await super().forward(method, path, *args, **more)

    sessions._client = NoInbox(hub, "a_mem")  # pyright: ignore[reportPrivateUsage]
    assert (
        await sessions._ask_through_inbox(  # pyright: ignore[reportPrivateUsage]
            back, "hello?", lambda _: None, asyncio.Event()
        )
        is None
    )
    # Learnt once: the next ask goes straight to the room.
    assert sessions._inbox is False  # pyright: ignore[reportPrivateUsage]


async def test_a_session_is_asked_over_the_channel_its_card_names_the_key_of(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hub = Hub(relays=(RELAY,))
    key = TokenSigner(Ed25519PrivateKey.generate()).verifier.public_b64()
    machine = machine_id(key)
    sent = {"host_machine": machine, "status": "idle", "url": f"{RELAY}/r_mine", "host_key": key}
    hub.direct.put(
        f"/v1/channels/{hub.channel}/rooms/r_mine",
        headers=headers("a_dev", **{"x-plural-fake-machine": machine}),
        json=sent,
    )

    class Passes(Direct):
        async def room_pass(self, channel: str, room: str) -> RoomPass:
            return RoomPass(room_pass="p", url=f"{RELAY}/{room}", expires_at=datetime.now(UTC))

    sessions = OrgSessions(
        Passes(hub, "a_dev"), room="r_here", repo=lambda: None, channel=lambda: hub.channel
    )
    (mine,) = await sessions.refresh()
    met: list[str | None] = []

    async def converse(client: SessionClient, *_: object) -> str:
        met.append(client.host_key)
        return "hello"

    monkeypatch.setattr(org_sessions, "converse", converse)
    assert await sessions.ask(mine, "hello?", lambda _: None, asyncio.Event()) == "hello"
    assert met == [key]
