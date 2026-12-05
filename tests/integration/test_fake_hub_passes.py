"""Room passes and access checks of the Hub contract (ADR 0025), on the public fake."""

from datetime import timedelta
from typing import Any

import pytest
from test_fake_hub_orgs import RELAY, Hub, code

from plural.security.entitlement import KEY_PATH, EntitlementVerifier, InvalidEntitlement

KEY = "A" * 43
ROOM = f"{RELAY}/r_one"


def team(url: str | None = ROOM) -> tuple[Hub, str, str, str]:
    """An owner and a guest member, with one room the owner shares."""
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_mem")
    channel = hub.channel("a_own", org).json()["id"]
    body = {"host_machine": "m_own", "status": "idle", "url": url}
    path = f"/v1/channels/{channel}/rooms/r_one"
    assert hub.send("a_own", "PUT", path, body, machine="m_own").status_code == 201
    return hub, org, channel, path


def ask(hub: Hub, who: str, path: str) -> Any:
    return hub.send(who, "POST", f"{path}/pass", {"key": KEY})


def access(hub: Hub, path: str, *accounts: str, who: str = "a_own", machine: str = "m_own") -> Any:
    body = {"accounts": list(accounts)}
    return hub.send(who, "POST", f"{path}/access", body, machine=machine)


def verifier(hub: Hub) -> EntitlementVerifier:
    return EntitlementVerifier.from_b64(hub.client.get(KEY_PATH).json()["key"])


def test_a_member_gets_a_short_pass_for_one_room_and_one_key() -> None:
    hub, _, channel, path = team()
    reply = ask(hub, "a_mem", path)
    assert reply.status_code == 200
    assert reply.json()["url"] == ROOM

    claims = verifier(hub).room_pass(reply.json()["room_pass"], now=hub.now)
    assert (claims.room, claims.channel, claims.account) == ("r_one", channel, "a_mem")
    assert (claims.name, claims.holder) == ("a_mem", KEY)
    assert claims.exp - claims.iat == timedelta(seconds=60)
    with pytest.raises(InvalidEntitlement, match="expired"):
        verifier(hub).room_pass(reply.json()["room_pass"], now=hub.now + timedelta(seconds=60))

    assert ask(hub, "a_out", path).status_code == 404
    assert hub.send("a_mem", "POST", f"{path}/pass", {"key": "short"}).status_code == 422


def test_a_pass_is_never_a_certificate_or_a_ticket() -> None:
    hub, _, _, path = team()
    room_pass = ask(hub, "a_mem", path).json()["room_pass"]
    checks = verifier(hub)
    with pytest.raises(InvalidEntitlement, match="malformed"):
        checks.verify(room_pass, now=hub.now)
    for audience in ("daemon", "teams", "remote"):
        with pytest.raises(InvalidEntitlement, match="malformed"):
            checks.ticket(room_pass, now=hub.now, audience=audience)


def test_over_the_limits_a_shared_room_is_still_open_and_an_archived_one_is_not() -> None:
    hub, org, channel, path = team()
    for name in ("b", "c"):
        assert hub.channel("a_own", org, name).status_code == 201
    hub.now += timedelta(days=15)
    assert ask(hub, "a_mem", path).status_code == 200

    assert hub.send("a_own", "DELETE", f"/v1/orgs/{org}/channels/{channel}").status_code == 204
    assert code(ask(hub, "a_mem", path)) == "channel_archived"
    assert code(access(hub, path, "a_mem")) == "channel_archived"


def test_a_room_without_an_address_cannot_be_joined() -> None:
    hub, _, _, path = team(url=None)
    assert code(ask(hub, "a_mem", path)) == "room_unreachable"
    shown = hub.send("a_own", "PATCH", path, {"url": ROOM}, machine="m_own")
    assert shown.json()["url"] == ROOM
    assert ask(hub, "a_mem", path).status_code == 200
    cleared = hub.send("a_own", "PATCH", path, {"url": None}, machine="m_own")
    assert cleared.json()["url"] is None


@pytest.mark.parametrize(
    "url",
    ["wss://elsewhere.test/r_one", f"{RELAY}/r_other", f"{RELAY}.evil.test/r_one"],
)
def test_only_the_rooms_own_address_on_a_known_relay_is_taken(url: str) -> None:
    hub, _, channel, path = team()
    changed = hub.send("a_own", "PATCH", path, {"url": url}, machine="m_own")
    assert code(changed) == "unknown_relay"
    body = {"host_machine": "m_own", "status": "idle", "url": url}
    published = hub.send("a_own", "PUT", path, body, machine="m_own")
    assert code(published) == "unknown_relay"
    [room] = hub.send("a_mem", "GET", f"/v1/channels/{channel}/rooms").json()["items"]
    assert room["url"] == ROOM


def test_only_the_host_asks_who_may_stay_and_a_removed_member_may_not() -> None:
    hub, org, _, path = team()
    both = access(hub, path, "a_mem", "a_out")
    assert both.json() == {"accounts": ["a_mem"]}

    assert code(access(hub, path, "a_mem", machine="m_other")) == "wrong_machine"
    assert code(access(hub, path, "a_mem", who="a_mem", machine="m_mem")) == "wrong_machine"
    assert access(hub, path).status_code == 422

    assert hub.remove("a_own", org, "a_mem").status_code == 204
    assert access(hub, path, "a_mem").json() == {"accounts": []}
    assert ask(hub, "a_mem", path).status_code == 404

    assert hub.send("a_own", "DELETE", path).status_code == 204
    assert access(hub, path, "a_own").status_code == 404
