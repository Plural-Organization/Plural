"""Direct messages on the public fake (plan stage 2): two people write, a third sees neither the
messages nor that they exist; admins included."""

from typing import Any

from tests.integration.test_fake_hub_chat import events, org_with_two, say
from tests.integration.test_fake_hub_orgs import code


def start(hub: Any, who: str, org: str, *members: str, title: str | None = None) -> Any:
    body: dict[str, Any] = {"members": list(members)}
    if title is not None:
        body["title"] = title
    return hub.send(who, "POST", f"/v1/orgs/{org}/conversations", body)


def test_two_write_and_a_third_sees_nothing_of_it() -> None:
    hub, org, _ = org_with_two()
    # The third is the organization's admin: admins do not read direct messages either.
    hub.add("a_own", org, "a_eve", role="admin")
    cursor = events(hub, "a_eve", org)["cursor"]

    made = start(hub, "a_bob", org, "a_own")
    assert made.status_code == 201
    dm = made.json()
    assert dm["members"] == ["a_bob", "a_own"]
    # Two people have one conversation: starting it again finds it.
    assert start(hub, "a_own", org, "a_bob").json()["id"] == dm["id"]

    sent = say(hub, "a_bob", dm["id"], "the staging key is in 1password")
    assert sent.status_code == 201
    reply = say(hub, "a_own", dm["id"], "thanks", reply_to=sent.json()["id"])
    assert reply.status_code == 201
    react = {"emoji": "👍", "on": True}
    path = f"/v1/messages/{sent.json()['id']}/reactions"
    assert hub.send("a_own", "POST", path, react).status_code == 200

    read = hub.send("a_own", "GET", f"/v1/channels/{dm['id']}/messages").json()["items"]
    assert [item["body"] for item in read] == ["the staging key is in 1password", "thanks"]

    # To the third the conversation is not there at all.
    assert hub.send("a_eve", "GET", f"/v1/channels/{dm['id']}/messages").status_code == 404
    assert code(say(hub, "a_eve", dm["id"], "hi")) == "not_found"
    assert hub.send("a_eve", "POST", path, react).status_code == 404
    listed = hub.send("a_eve", "GET", f"/v1/orgs/{org}/conversations").json()["items"]
    assert listed == []
    seen = events(hub, "a_eve", org, cursor)["items"]
    assert all(item["kind"] not in ("message", "conversation") for item in seen), seen

    # The two are told, and the latest conversation comes first.
    told = events(hub, "a_bob", org, cursor)["items"]
    assert {item["kind"] for item in told} >= {"message", "conversation"}
    mine = hub.send("a_bob", "GET", f"/v1/orgs/{org}/conversations").json()["items"]
    assert [item["id"] for item in mine] == [dm["id"]]
    assert mine[0]["last_message_at"] is not None


def test_a_small_group_has_a_name_and_strangers_cannot_be_added() -> None:
    hub, org, _ = org_with_two()
    hub.add("a_own", org, "a_eve")
    group = start(hub, "a_own", org, "a_bob", "a_eve", title="Launch").json()
    assert (group["members"], group["title"]) == (["a_bob", "a_eve", "a_own"], "Launch")
    # Another group of the same people is another conversation.
    assert start(hub, "a_own", org, "a_bob", "a_eve").json()["id"] != group["id"]

    assert code(start(hub, "a_own", org, "a_out")) == "not_found"
    assert code(start(hub, "a_own", org, "a_own")) == "alone"
    assert start(hub, "a_out", org, "a_own").status_code == 404
    # A mention reaches only who is in the conversation.
    dm = start(hub, "a_own", org, "a_bob").json()
    said = say(hub, "a_own", dm["id"], "@eve look", mentions=["a_eve", "a_bob"]).json()
    assert said["mentions"] == ["a_bob"]
