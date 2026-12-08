"""Private rooms on the public fake (plan stage 2): listed in the channel, entered only by who
the owner let in, by asking or ahead of time."""

from typing import Any

from tests.integration.test_fake_hub_chat import events
from tests.integration.test_fake_hub_orgs import Hub, code
from tests.integration.test_fake_hub_passes import access, ask, team


def private(hub: Hub, path: str) -> Any:
    return hub.send("a_own", "PATCH", path, {"visibility": "private"}, machine="m_own")


def seen(hub: Hub, who: str, channel: str) -> dict[str, Any]:
    [room] = hub.send(who, "GET", f"/v1/channels/{channel}/rooms").json()["items"]
    return room


def test_without_a_yes_from_the_owner_there_is_no_pass() -> None:
    hub, _, channel, path = team()
    assert private(hub, path).status_code == 200

    # Still listed, with what the reader may do; who was let in is the owner's to know.
    assert seen(hub, "a_mem", channel)["entry"] == "none"
    assert seen(hub, "a_mem", channel)["visibility"] == "private"
    assert seen(hub, "a_own", channel)["entry"] == "owner"
    assert code(ask(hub, "a_mem", path)) == "not_allowed"
    assert access(hub, path, "a_own", "a_mem").json()["accounts"] == ["a_own"]

    # A host sharing again after a restart does not open the room.
    again = {"host_machine": "m_own", "status": "idle", "url": seen(hub, "a_own", channel)["url"]}
    hub.send("a_own", "PUT", path, again, machine="m_own")
    assert seen(hub, "a_mem", channel)["visibility"] == "private"


def test_asking_reaches_the_owner_only_and_a_yes_lets_in() -> None:
    hub, org, channel, path = team()
    hub.add("a_own", org, "a_eve")
    private(hub, path)
    cursors = {who: events(hub, who, org)["cursor"] for who in ("a_own", "a_mem", "a_eve")}

    made = hub.send("a_mem", "POST", f"{path}/requests", {"note": "pairing on auth"})
    assert made.status_code == 201
    request = made.json()
    assert (request["status"], request["note"]) == ("pending", "pairing on auth")
    assert seen(hub, "a_mem", channel)["entry"] == "asked"
    assert code(hub.send("a_mem", "POST", f"{path}/requests", {})) == "already_asked"

    def told(who: str) -> list[dict[str, Any]]:
        page = events(hub, who, org, cursors[who])["items"]
        return [item for item in page if item["kind"] == "room_request"]

    assert [item["request"]["id"] for item in told("a_own")] == [request["id"]]
    assert told("a_eve") == []
    inbox = hub.send("a_own", "GET", f"/v1/orgs/{org}/room-requests").json()["items"]
    assert [item["id"] for item in inbox] == [request["id"]]
    assert hub.send("a_eve", "GET", f"/v1/orgs/{org}/room-requests").json()["items"] == []

    assert hub.send("a_eve", "PUT", f"{path}/people/a_mem").status_code == 403
    room = hub.send("a_own", "PUT", f"{path}/people/a_mem").json()
    assert room["allowed"] == ["a_mem"]
    assert seen(hub, "a_mem", channel)["entry"] == "allowed"
    assert ask(hub, "a_mem", path).status_code == 200
    # The ask and its answer are one request, told once as it is now.
    assert [item["request"]["status"] for item in told("a_mem")] == ["allowed"]
    assert hub.send("a_own", "GET", f"/v1/orgs/{org}/room-requests").json()["items"] == []


def test_a_person_put_out_loses_the_room_and_a_no_is_an_answer() -> None:
    hub, org, channel, path = team()
    hub.add("a_own", org, "a_eve")
    private(hub, path)
    # Let in ahead of time, without asking.
    hub.send("a_own", "PUT", f"{path}/people/a_mem")
    assert access(hub, path, "a_mem").json()["accounts"] == ["a_mem"]

    hub.send("a_own", "DELETE", f"{path}/people/a_mem")
    assert access(hub, path, "a_mem").json()["accounts"] == []
    assert code(ask(hub, "a_mem", path)) == "not_allowed"

    hub.send("a_eve", "POST", f"{path}/requests", {})
    hub.send("a_own", "DELETE", f"{path}/people/a_eve")
    assert seen(hub, "a_eve", channel)["entry"] == "none"

    # Opened again, everyone in the channel may come in.
    hub.send("a_own", "PATCH", path, {"visibility": "open"}, machine="m_own")
    assert ask(hub, "a_eve", path).status_code == 200
    assert code(hub.send("a_eve", "POST", f"{path}/requests", {})) == "already_allowed"


def test_a_hidden_room_is_not_there_for_anyone_not_let_in() -> None:
    hub, org, channel, path = team()
    hub.add("a_own", org, "a_adm", role="admin")
    hidden = {"visibility": "hidden"}
    assert hub.send("a_own", "PATCH", path, hidden, machine="m_own").status_code == 200

    rooms = f"/v1/channels/{channel}/rooms"
    # Not listed, not asked into, not passed into: to them, admins included, there is no room.
    for who in ("a_mem", "a_adm"):
        assert hub.send(who, "GET", rooms).json()["items"] == []
        assert code(ask(hub, who, path)) == "not_found"
        assert code(hub.send(who, "POST", f"{path}/requests", {})) == "not_found"
    archive = {"status": "archived"}
    assert code(hub.send("a_adm", "PATCH", path, archive)) == "not_found"
    assert code(hub.send("a_adm", "DELETE", path)) == "not_found"

    # Let in by the owner, they see it and may come in.
    hub.send("a_own", "PUT", f"{path}/people/a_mem")
    assert seen(hub, "a_mem", channel)["entry"] == "allowed"
    assert ask(hub, "a_mem", path).status_code == 200
    assert hub.send("a_adm", "GET", rooms).json()["items"] == []
