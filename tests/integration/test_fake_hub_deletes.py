"""What can be deleted for good on the public fake: a topic, a page put away, an organization."""

from tests.integration.test_fake_hub_chat import events, org_with_two, say
from tests.integration.test_fake_hub_orgs import code


def test_a_topic_is_deleted_with_its_messages_and_its_starter_stays() -> None:
    hub, org, channel = org_with_two()
    hub.add("a_own", org, "a_eve")
    starter = say(hub, "a_own", channel, "token refresh is flaky").json()
    topic = hub.send(
        "a_bob",
        "POST",
        f"/v1/channels/{channel}/topics",
        {"title": "Token refresh", "from_message": starter["id"], "body": "looking"},
    ).json()
    cursor = events(hub, "a_own", org)["cursor"]

    assert code(hub.send("a_eve", "DELETE", f"/v1/topics/{topic['id']}")) == "forbidden"
    assert hub.send("a_bob", "DELETE", f"/v1/topics/{topic['id']}").status_code == 204

    assert hub.send("a_own", "GET", f"/v1/topics/{topic['id']}/messages").status_code == 404
    assert hub.send("a_own", "GET", f"/v1/channels/{channel}/topics").json()["items"] == []
    [left] = hub.send("a_own", "GET", f"/v1/channels/{channel}/messages").json()["items"]
    assert (left["id"], left["thread_id"]) == (starter["id"], None)
    happened = events(hub, "a_own", org, cursor)["items"]
    assert {
        "kind": "removed",
        "what": "topic",
        "id": topic["id"],
        "channel_id": channel,
    } in happened
    # Started again from the same message, as if the topic never was.
    again = {"title": "Again", "from_message": starter["id"]}
    assert hub.send("a_own", "POST", f"/v1/channels/{channel}/topics", again).status_code == 201


def test_a_page_is_deleted_only_once_put_away_and_takes_its_pages_along() -> None:
    hub, org, channel = org_with_two()
    hub.add("a_own", org, "a_eve")
    path = f"/v1/channels/{channel}/context"
    parent = hub.send("a_bob", "POST", path, {"title": "Backend"}).json()["id"]
    child = hub.send("a_bob", "POST", path, {"title": "Tokens", "parent_id": parent}).json()["id"]

    assert code(hub.send("a_bob", "DELETE", f"/v1/context/{parent}")) == "not_archived"
    hub.send("a_bob", "PATCH", f"/v1/context/{parent}", {"status": "archived"})
    assert code(hub.send("a_eve", "DELETE", f"/v1/context/{parent}")) == "forbidden"
    assert hub.send("a_bob", "DELETE", f"/v1/context/{parent}").status_code == 204
    for gone in (parent, child):
        assert hub.send("a_bob", "GET", f"/v1/context/{gone}").status_code == 404
    assert hub.send("a_bob", "GET", f"{path}?status=archived").json()["items"] == []

    # A suggestion nobody took in can be deleted by who made it, without putting it away first.
    suggested = hub.send("a_eve", "POST", path, {"title": "Maybe", "proposed": True}).json()
    assert hub.send("a_eve", "DELETE", f"/v1/context/{suggested['id']}").status_code == 204

    # The organization's pages are deleted by owners and admins only.
    org_path = f"/v1/orgs/{org}/context"
    ours = hub.send("a_own", "POST", org_path, {"title": "Company"}).json()["id"]
    hub.send("a_own", "PATCH", f"/v1/context/{ours}", {"status": "archived"})
    assert code(hub.send("a_bob", "DELETE", f"/v1/context/{ours}")) == "forbidden"
    assert hub.send("a_own", "DELETE", f"/v1/context/{ours}").status_code == 204


def test_only_the_owner_deletes_an_organization_and_everything_in_it_goes() -> None:
    hub, org, channel = org_with_two()
    say(hub, "a_own", channel, "hello")
    hub.send("a_own", "POST", f"/v1/channels/{channel}/context", {"title": "Rules"})

    assert code(hub.send("a_bob", "DELETE", f"/v1/orgs/{org}")) == "forbidden"
    assert hub.send("a_own", "DELETE", f"/v1/orgs/{org}").status_code == 204

    assert hub.send("a_own", "GET", "/v1/orgs").json()["items"] == []
    assert hub.send("a_bob", "GET", f"/v1/channels/{channel}/messages").status_code == 404
    assert hub.send("a_own", "GET", f"/v1/orgs/{org}/members").status_code == 404
