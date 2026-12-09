"""What an organization and its channels know, as pages (ADR 0027), on the public fake."""

from datetime import timedelta
from typing import Any

from tests.integration.test_fake_hub_chat import events, org_with_two
from tests.integration.test_fake_hub_orgs import Hub


def page(hub: Hub, who: str, path: str, title: str = "", body: str = "", **extra: object) -> Any:
    return hub.send(who, "POST", path, {"title": title, "body": body, **extra})


def change(hub: Hub, who: str, entry: str, **fields: object) -> Any:
    return hub.send(who, "PATCH", f"/v1/context/{entry}", fields)


def history(hub: Hub, who: str, entry: str) -> list[Any]:
    return hub.send(who, "GET", f"/v1/context/{entry}/history").json()["items"]


def test_only_admins_write_the_organization_context_but_anyone_may_propose() -> None:
    hub, org, _ = org_with_two()
    path = f"/v1/orgs/{org}/context"

    made = page(hub, "a_own", path, "What we make", "Plural: multiplayer for coding agents.")
    assert made.status_code == 201
    assert made.json()["status"] == "active"
    assert made.json()["channel_id"] is None
    assert made.json()["version"] == 1

    assert page(hub, "a_bob", path, "Ours", "Something").status_code == 403
    proposed = page(hub, "a_bob", path, "Release day", "We ship on Thursdays.", proposed=True)
    assert proposed.status_code == 201
    assert proposed.json()["status"] == "proposed"

    listed = hub.send("a_bob", "GET", path).json()["items"]
    assert [e["title"] for e in listed] == ["What we make"]
    waiting = hub.send("a_bob", "GET", f"{path}?status=proposed").json()["items"]
    assert [e["title"] for e in waiting] == ["Release day"]

    # A suggestion is not found by search, so no agent relies on it, until a person takes it in.
    def found() -> list[str]:
        hits = hub.send("a_bob", "GET", f"{path}/search?q=thursdays").json()["items"]
        return [hit["entry"]["title"] for hit in hits]

    assert found() == []
    entry = proposed.json()["id"]
    assert change(hub, "a_bob", entry, status="active").status_code == 403
    taken = change(hub, "a_own", entry, status="active")
    assert taken.json()["status"] == "active"
    assert taken.json()["version"] == 2
    assert found() == ["Release day"]

    assert hub.send("a_stranger", "GET", path).status_code == 404


def test_a_page_starts_empty_and_typing_makes_one_version_until_a_pause() -> None:
    hub, _, channel = org_with_two()
    made = page(hub, "a_bob", f"/v1/channels/{channel}/context", icon="🔑")
    assert made.status_code == 201
    assert (made.json()["title"], made.json()["body"], made.json()["icon"]) == ("", "", "🔑")
    entry = made.json()["id"]

    hub.now += timedelta(seconds=2)
    change(hub, "a_bob", entry, title="API style")
    hub.now += timedelta(seconds=2)
    change(hub, "a_bob", entry, body="Version the API in the path.")
    assert [r["version"] for r in history(hub, "a_bob", entry)] == [1]

    # Somebody else's edit is a version of its own, and so is the same person's after a pause.
    change(hub, "a_own", entry, body="Version in the path. No headers.")
    hub.now += timedelta(minutes=11)
    last = change(hub, "a_own", entry, body="Version in the path, /v1 and /v2. No headers.")
    assert last.json()["version"] == 3
    kept = history(hub, "a_own", entry)
    assert [(r["version"], r["edited_by"]) for r in kept] == [
        (3, "a_own"),
        (2, "a_own"),
        (1, "a_bob"),
    ]
    assert kept[2]["title"] == "API style"
    assert kept[2]["body"] == "Version the API in the path."

    # Pinning is not typing: it always makes a version.
    assert change(hub, "a_own", entry, pinned=True).json()["version"] == 4
    assert change(hub, "a_own", entry, icon=None).json()["icon"] is None

    assert change(hub, "a_bob", entry).status_code == 422
    assert change(hub, "a_bob", entry, title=None).status_code == 422
    assert change(hub, "a_bob", entry, status="proposed").status_code == 422


def test_pages_nest_in_their_own_context_and_go_away_together() -> None:
    hub, org, channel = org_with_two()
    path = f"/v1/channels/{channel}/context"
    backend = page(hub, "a_bob", path, "Backend").json()["id"]
    api = page(hub, "a_bob", path, "API", parent_id=backend).json()
    auth = page(hub, "a_bob", path, "Auth", parent_id=backend).json()
    deep = page(hub, "a_bob", path, "Versioning", parent_id=api["id"]).json()
    assert api["parent_id"] == backend
    assert auth["position"] > api["position"]

    other = page(hub, "a_own", f"/v1/orgs/{org}/context", "Company").json()["id"]
    assert page(hub, "a_bob", path, "Lost", parent_id=other).status_code == 422
    assert change(hub, "a_bob", backend, parent_id=deep["id"]).status_code == 422
    moved = change(hub, "a_bob", auth["id"], parent_id=api["id"])
    assert moved.json()["parent_id"] == api["id"]
    assert change(hub, "a_bob", auth["id"], parent_id=None).json()["parent_id"] is None

    assert change(hub, "a_bob", backend, status="archived").status_code == 200
    archived = hub.send("a_bob", "GET", f"{path}?status=archived").json()["items"]
    assert {e["title"] for e in archived} == {"Backend", "API", "Versioning"}
    assert page(hub, "a_bob", path, "Late", parent_id=backend).status_code == 409

    change(hub, "a_bob", backend, status="active")
    active = hub.send("a_bob", "GET", path).json()["items"]
    assert {e["title"] for e in active} == {"Backend", "API", "Auth", "Versioning"}


def test_only_the_author_or_an_admin_puts_a_page_away() -> None:
    hub, _, channel = org_with_two()
    entry = page(hub, "a_own", f"/v1/channels/{channel}/context", "Owner's", "Rule").json()["id"]
    assert change(hub, "a_bob", entry, status="archived").status_code == 403
    assert change(hub, "a_own", entry, status="archived").json()["status"] == "archived"

    mine = page(hub, "a_bob", f"/v1/channels/{channel}/context", "Bob's", "Rule").json()["id"]
    assert change(hub, "a_bob", mine, status="archived").status_code == 200
    archived = hub.send("a_bob", "GET", f"/v1/channels/{channel}/context?status=archived")
    assert {e["id"] for e in archived.json()["items"]} == {entry, mine}


def test_pinned_context_has_a_size_limit_per_scope() -> None:
    hub, org, channel = org_with_two()
    path = f"/v1/channels/{channel}/context"
    assert page(hub, "a_own", path, "Big", "x" * 6000, pinned=True).status_code == 201
    assert page(hub, "a_own", path, "Too much", "y" * 2500, pinned=True).status_code == 422
    unpinned = page(hub, "a_own", path, "Searchable", "y" * 2500)
    assert unpinned.status_code == 201
    assert change(hub, "a_own", unpinned.json()["id"], pinned=True).status_code == 422
    # Another scope has its own room.
    org_path = f"/v1/orgs/{org}/context"
    assert page(hub, "a_own", org_path, "Org", "z" * 6000, pinned=True).status_code == 201


def test_search_ranks_active_pages_of_the_organization_and_the_asked_channel() -> None:
    hub, org, backend = org_with_two()
    frontend = hub.channel("a_own", org, "frontend").json()["id"]
    page(hub, "a_own", f"/v1/orgs/{org}/context", "Company", "We build Plural for teams.")
    page(hub, "a_bob", f"/v1/channels/{backend}/context", "Auth tokens", "Tokens expire in a day.")
    page(hub, "a_bob", f"/v1/channels/{frontend}/context", "Tokens in the UI", "Show token age.")
    gone = page(hub, "a_bob", f"/v1/channels/{backend}/context", "Old tokens", "Tokens never.")
    change(hub, "a_bob", gone.json()["id"], status="archived")

    everywhere = hub.send("a_bob", "GET", f"/v1/orgs/{org}/context/search?q=tokens").json()
    assert [h["entry"]["title"] for h in everywhere["items"]] == ["Auth tokens", "Tokens in the UI"]
    assert "expire" in everywhere["items"][0]["snippet"]

    one = hub.send(
        "a_bob", "GET", f"/v1/orgs/{org}/context/search?q=tokens%20plural&channel={backend}"
    )
    assert [h["entry"]["title"] for h in one.json()["items"]] == ["Auth tokens", "Company"]

    assert hub.send("a_bob", "GET", f"/v1/orgs/{org}/context/search?q=%20").status_code == 400
    assert hub.send("a_stranger", "GET", f"/v1/orgs/{org}/context/search?q=x").status_code == 404


def test_every_change_reaches_the_event_stream_and_an_archived_channel_is_read_only() -> None:
    hub, org, channel = org_with_two()
    start = events(hub, "a_bob", org)["cursor"]
    made = page(hub, "a_own", f"/v1/channels/{channel}/context", "Rule", "Review before merge.")
    seen = events(hub, "a_bob", org, start)["items"]
    assert [(e["kind"], e["entry"]["id"]) for e in seen] == [("context", made.json()["id"])]

    hub.send("a_own", "DELETE", f"/v1/orgs/{org}/channels/{channel}")
    late = page(hub, "a_own", f"/v1/channels/{channel}/context", "Late", "Too late.")
    assert late.status_code == 409
    assert hub.send("a_bob", "GET", f"/v1/channels/{channel}/context").status_code == 200


def test_a_room_reads_its_channel_pinned_brief_and_searches_from_the_channel() -> None:
    hub, org, channel = org_with_two()
    other = hub.channel("a_own", org, "frontend").json()["id"]
    org_path = f"/v1/orgs/{org}/context"
    chan_path = f"/v1/channels/{channel}/context"
    top = page(hub, "a_own", org_path, "Company", "We build Plural.", pinned=True).json()
    page(hub, "a_own", org_path, "Unpinned", "Only by search.")
    rules = page(hub, "a_bob", chan_path, "Rules", "Review first.", pinned=True).json()
    page(hub, "a_bob", chan_path, "Deep", "Inside rules.", pinned=True, parent_id=rules["id"])
    page(hub, "a_bob", chan_path, "First", "Before rules.", pinned=True, position=0.5)
    page(hub, "a_bob", f"/v1/channels/{other}/context", "Theirs", "Tokens.", pinned=True)

    brief = hub.send("a_bob", "GET", f"{chan_path}/brief").json()
    assert brief["organization_id"] == org
    assert [e["title"] for e in brief["organization"]] == ["Company"]
    assert [e["title"] for e in brief["channel"]] == ["First", "Rules", "Deep"]

    found = hub.send("a_bob", "GET", f"{chan_path}/search?q=tokens%20plural").json()["items"]
    assert [h["entry"]["title"] for h in found] == ["Company"]

    read = hub.send("a_bob", "GET", f"/v1/context/{top['id']}")
    assert read.json()["body"] == "We build Plural."
    assert hub.send("a_stranger", "GET", f"/v1/context/{top['id']}").status_code == 404
    assert hub.send("a_stranger", "GET", f"{chan_path}/brief").status_code == 404


def test_an_admin_lets_a_members_agents_write_the_channel_context_at_once() -> None:
    hub, org, channel = org_with_two()
    agent = {"by": "agent", "room_id": "room_1"}
    in_channel = f"/v1/channels/{channel}/context"
    in_org = f"/v1/orgs/{org}/context"

    waits = page(hub, "a_bob", in_channel, "Deploy", "Fridays", proposed=True, source=agent)
    assert waits.json()["status"] == "proposed"

    # Only owners and admins let someone's agents in, and the member cannot do it for themselves.
    let = {"agent_writes_context": True}
    assert hub.send("a_bob", "PATCH", f"/v1/orgs/{org}/members/a_bob", let).status_code == 403
    allowed = hub.send("a_own", "PATCH", f"/v1/orgs/{org}/members/a_bob", let)
    assert allowed.json()["agent_writes_context"] is True

    straight = page(hub, "a_bob", in_channel, "Deploy", "Fridays", proposed=True, source=agent)
    assert straight.json()["status"] == "active"
    # A person's own suggestion, and anything for the organization, still waits.
    person = page(hub, "a_bob", in_channel, "Idea", "Maybe", proposed=True)
    assert person.json()["status"] == "proposed"
    org_page = page(hub, "a_bob", in_org, "Ours", "All", proposed=True, source=agent)
    assert org_page.json()["status"] == "proposed"

    off = {"agent_writes_context": False}
    hub.send("a_own", "PATCH", f"/v1/orgs/{org}/members/a_bob", off)
    again = page(hub, "a_bob", in_channel, "Deploy", "Fridays", proposed=True, source=agent)
    assert again.json()["status"] == "proposed"
