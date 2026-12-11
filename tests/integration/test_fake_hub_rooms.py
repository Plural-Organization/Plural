"""Channel and shared-room lifecycle of the Hub contract (ADR 0023), on the public fake."""

from typing import Any

from test_fake_hub_orgs import Hub, code

from plural.protocol.remote import machine_id


def team() -> tuple[Hub, str, str]:
    """An owner, an admin and a developer with one room shared by the developer."""
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_adm", role="admin")
    hub.add("a_own", org, "a_dev", billing_role="contributor")
    channel = hub.channel("a_own", org).json()["id"]
    assert hub.publish("a_dev", channel, "r_one").status_code == 201
    return hub, org, channel


def update(hub: Hub, who: str, channel: str, machine: str | None = None, **body: object) -> Any:
    path = f"/v1/channels/{channel}/rooms/r_one"
    return hub.send(who, "PATCH", path, body, machine=machine)


def rooms(hub: Hub, channel: str) -> list[Any]:
    return hub.send("a_own", "GET", f"/v1/channels/{channel}/rooms").json()["items"]


def test_a_room_made_private_is_not_brought_back_by_its_host() -> None:
    hub, _, channel = team()
    path = f"/v1/channels/{channel}/rooms/r_one"
    assert hub.send("a_dev", "DELETE", path).status_code == 204
    assert rooms(hub, channel) == []

    beat = update(hub, "a_dev", channel, "m_dev", status="running")
    assert beat.status_code == 404
    assert rooms(hub, channel) == []
    assert hub.publish("a_dev", channel, "r_one").status_code == 201, "sharing again is explicit"


def test_only_the_rooms_owner_or_a_manager_removes_it() -> None:
    hub, org, channel = team()
    hub.add("a_own", org, "a_mem")
    path = f"/v1/channels/{channel}/rooms/r_one"
    assert hub.send("a_mem", "DELETE", path).status_code == 403
    assert hub.send("a_out", "DELETE", path).status_code == 404
    other = hub.channel("a_own", org, "other").json()["id"]
    assert hub.send("a_own", "DELETE", f"/v1/channels/{other}/rooms/r_one").status_code == 404
    assert hub.send("a_adm", "DELETE", path).status_code == 204


def test_the_host_updates_its_room_without_sending_everything_again() -> None:
    hub, _, channel = team()
    assert update(hub, "a_dev", channel, "m_dev", title="Fix", repo="web").status_code == 200
    beat = update(hub, "a_dev", channel, "m_dev", status="waiting").json()
    assert (beat["status"], beat["title"], beat["repo"]) == ("waiting", "Fix", "web")
    assert update(hub, "a_dev", channel, "m_dev", title=None).json()["title"] is None

    assert code(update(hub, "a_dev", channel, status="running")) == "wrong_machine"
    assert code(update(hub, "a_dev", channel, "m_other", status="running")) == "wrong_machine"
    assert update(hub, "a_dev", channel, "m_dev").status_code == 422
    assert update(hub, "a_dev", channel, "m_dev", status=None).status_code == 422
    assert update(hub, "a_dev", channel, "m_dev", visibility="secret").status_code == 422


def test_a_manager_may_only_archive_someone_elses_room() -> None:
    hub, _, channel = team()
    assert update(hub, "a_adm", channel, "m_adm", status="running").status_code == 403
    assert update(hub, "a_adm", channel, status="archived", title="Mine").status_code == 403
    assert update(hub, "a_adm", channel, status="archived").json()["status"] == "archived"
    assert code(update(hub, "a_dev", channel, "m_dev", status="running")) == "room_archived"


def test_handing_a_room_over_moves_it_to_the_new_owners_computer() -> None:
    hub, org, channel = team()
    hub.add("a_own", org, "a_new", billing_role="contributor")
    hub.add("a_own", org, "a_mem")

    assert update(hub, "a_adm", channel, owner_account_id="a_new").status_code == 403
    assert code(update(hub, "a_dev", channel, owner_account_id="a_mem")) == "contributor_required"
    assert update(hub, "a_dev", channel, owner_account_id="a_out").status_code == 404
    handed = update(hub, "a_dev", channel, owner_account_id="a_new").json()
    assert (handed["owner_account_id"], handed["host_machine"]) == ("a_new", "m_dev")

    assert update(hub, "a_dev", channel, "m_dev", status="running").status_code == 403
    assert code(update(hub, "a_new", channel, "m_new", status="running")) == "wrong_machine"
    moved = update(hub, "a_new", channel, "m_new", host_machine="m_new", status="idle")
    assert moved.json()["host_machine"] == "m_new"
    assert hub.members("a_own", org)["a_new"]["seat_status"] == "inactive", "only waiting"
    assert update(hub, "a_new", channel, "m_new", status="running").status_code == 200
    assert hub.members("a_own", org)["a_new"]["seat_status"] == "active"
    assert code(update(hub, "a_new", channel, "m_new", host_machine="m_dev")) == "wrong_machine"


def test_a_rooms_host_key_is_the_key_of_the_computer_that_hosts_it() -> None:
    """ADR 0037: whoever comes into the room expects this key, so the hub takes no other."""
    hub, _, channel = team()
    key, other = "A" * 43, "B" * 42 + "A"
    here, there = machine_id(key), machine_id(other)
    path = f"/v1/channels/{channel}/rooms/r_one"

    def share(**body: object) -> Any:
        asked = {"host_machine": here, "status": "idle", **body}
        return hub.send("a_dev", "PUT", path, asked, machine=here)

    assert share().json()["host_key"] is None
    assert code(share(host_key=other)) == "wrong_machine"
    assert share(host_key=key).json()["host_key"] == key
    assert rooms(hub, channel)[0]["host_key"] == key

    assert code(update(hub, "a_dev", channel, here, host_key=other)) == "wrong_machine"
    assert update(hub, "a_dev", channel, here, host_key=None).status_code == 422
    assert update(hub, "a_dev", channel, here, status="running").json()["host_key"] == key
    assert update(hub, "a_dev", channel, visibility="private").json()["host_key"] == key

    moved = update(hub, "a_dev", channel, there, host_machine=there, status="idle")
    assert moved.json()["host_key"] is None, "the old computer's key is not the new one's"
    back = update(hub, "a_dev", channel, here, host_machine=here, host_key=key)
    assert back.json()["host_key"] == key
    assert share().json()["host_key"] is None, "shared by a host that offers no sealed channel"


def test_updates_stop_over_the_limits_like_publications_do() -> None:
    hub, org, channel = team()
    for name in ("b", "c"):
        assert hub.channel("a_own", org, name).status_code == 201
    hub.now = hub.now.replace(year=hub.now.year + 1)
    assert code(update(hub, "a_dev", channel, "m_dev", status="running")) == "over_limit"
    assert update(hub, "a_dev", channel, "m_dev", status="offline").status_code == 200
    assert code(update(hub, "a_dev", channel, status="offline")) == "wrong_machine"
    assert update(hub, "a_dev", channel, status="archived").status_code == 200


def test_managers_rename_and_describe_a_channel_until_it_is_archived() -> None:
    hub, org, channel = team()
    path = f"/v1/orgs/{org}/channels/{channel}"
    assert hub.send("a_dev", "PATCH", path, {"name": "Mine"}).status_code == 403
    renamed = hub.send("a_adm", "PATCH", path, {"name": "Backend", "description": "API"}).json()
    assert (renamed["name"], renamed["description"]) == ("Backend", "API")
    cleared = hub.send("a_adm", "PATCH", path, {"description": None}).json()
    assert (cleared["name"], cleared["description"]) == ("Backend", None)
    assert hub.send("a_adm", "PATCH", path, {}).status_code == 422
    assert hub.send("a_adm", "PATCH", path, {"name": None}).status_code == 422

    assert hub.send("a_own", "DELETE", path).status_code == 204
    assert code(hub.send("a_adm", "PATCH", path, {"name": "Again"})) == "channel_archived"
    elsewhere = hub.org("a_own", "second")
    wrong = f"/v1/orgs/{elsewhere}/channels/{channel}"
    assert hub.send("a_own", "PATCH", wrong, {"name": "Stolen"}).status_code == 404
