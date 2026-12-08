"""Which rooms a room's agent may ask (ADR 0032): the rooms of its organization, read from the fake
hub as the room's owner."""

from typing import Any

from test_hub_host import Hub

from plural.host.org_sessions import OrgSessions
from plural.protocol.commands import HubProof
from plural.protocol.hub import RoomPass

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
            headers={"x-plural-fake-account": self.account},
            content=data,
        )
        assert reply.status_code < 300, reply.text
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
