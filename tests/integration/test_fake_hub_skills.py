"""Team skills on the public fake (plan stage 3.4): the organization's, the channel's and the
room's own reach a room's agent; a room's owner turns off what it inherits."""

from typing import Any

from tests.integration.test_fake_hub_orgs import Hub, code
from tests.integration.test_fake_hub_passes import team


def skill(name: str, body: str = "Do it well.") -> dict[str, str]:
    return {"name": name, "description": f"How we do {name}", "body": body}


def resolved(hub: Hub, path: str, who: str = "a_own") -> Any:
    return hub.send(who, "GET", f"{path}/skills").json()


def names(page: Any) -> list[tuple[str, str]]:
    return [(item["level"], item["name"]) for item in page["skills"]]


def test_every_level_reaches_the_room_and_the_lower_one_wins() -> None:
    hub, org, channel, path = team()

    assert code(hub.send("a_mem", "POST", f"/v1/orgs/{org}/skills", skill("deploy"))) == "forbidden"
    assert hub.send("a_own", "POST", f"/v1/orgs/{org}/skills", skill("deploy")).status_code == 201
    assert hub.send("a_own", "POST", f"/v1/orgs/{org}/skills", skill("review")).status_code == 201
    taken = hub.send("a_own", "POST", f"/v1/orgs/{org}/skills", skill("deploy"))
    assert code(taken) == "name_taken"

    # The channel's creator adds the channel's; a member does not.
    channel_skills = f"/v1/channels/{channel}/skills"
    assert hub.send("a_mem", "POST", channel_skills, skill("deploy")).status_code == 403
    made = hub.send("a_own", "POST", channel_skills, skill("deploy", "Deploy with make ship."))
    assert made.status_code == 201
    # The room's owner adds the room's own.
    assert hub.send("a_mem", "POST", f"{path}/skills", skill("notes")).status_code == 403
    assert hub.send("a_own", "POST", f"{path}/skills", skill("notes")).status_code == 201

    page = resolved(hub, path)
    assert names(page) == [("organization", "review"), ("channel", "deploy"), ("room", "notes")]
    deploy = next(item for item in page["skills"] if item["name"] == "deploy")
    assert deploy["body"] == "Deploy with make ship."
    # Anyone who may come in sees the same.
    assert names(resolved(hub, path, "a_mem")) == names(page)


def test_a_room_owner_turns_off_what_it_inherits() -> None:
    hub, org, _, path = team()
    review = hub.send("a_own", "POST", f"/v1/orgs/{org}/skills", skill("review")).json()
    own = hub.send("a_own", "POST", f"{path}/skills", skill("notes")).json()

    assert hub.send("a_mem", "PUT", f"{path}/skills-off/{review['id']}").status_code == 403
    off = hub.send("a_own", "PUT", f"{path}/skills-off/{review['id']}").json()
    assert names(off) == [("room", "notes")]
    assert [item["name"] for item in off["off"]] == ["review"]
    # Its own skill is removed, not turned off.
    assert hub.send("a_own", "PUT", f"{path}/skills-off/{own['id']}").status_code == 404

    back = hub.send("a_own", "DELETE", f"{path}/skills-off/{review['id']}").json()
    assert names(back) == [("organization", "review"), ("room", "notes")]

    # Edited and removed by who may add it at that level.
    edit = {"body": "Two reviewers."}
    assert hub.send("a_mem", "PATCH", f"/v1/skills/{review['id']}", edit).status_code == 403
    assert hub.send("a_own", "PATCH", f"/v1/skills/{review['id']}", edit).json()["body"] == (
        "Two reviewers."
    )
    assert hub.send("a_own", "DELETE", f"/v1/skills/{review['id']}").status_code == 204
    assert names(resolved(hub, path)) == [("room", "notes")]


def test_a_new_room_in_the_channel_gets_the_channel_skills() -> None:
    hub, _, channel, _ = team()
    hub.send("a_own", "POST", f"/v1/channels/{channel}/skills", skill("deploy"))
    second = f"/v1/channels/{channel}/rooms/r_two"
    body = {"host_machine": "m_own", "status": "idle", "url": None}
    assert hub.send("a_own", "PUT", second, body, machine="m_own").status_code == 201
    assert names(resolved(hub, second)) == [("channel", "deploy")]
