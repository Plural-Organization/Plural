"""What an organization and its channels know (ADR 0027), on the public fake."""

from typing import Any

from tests.integration.test_fake_hub_chat import events, org_with_two
from tests.integration.test_fake_hub_orgs import Hub


def note(hub: Hub, who: str, path: str, title: str, body: str, **extra: object) -> Any:
    return hub.send(who, "POST", path, {"title": title, "body": body, **extra})


def test_only_admins_write_the_organization_context_but_anyone_may_propose() -> None:
    hub, org, _ = org_with_two()
    path = f"/v1/orgs/{org}/context"

    made = note(hub, "a_own", path, "What we make", "Plural: multiplayer for coding agents.")
    assert made.status_code == 201
    assert made.json()["status"] == "active"
    assert made.json()["channel_id"] is None
    assert made.json()["version"] == 1

    assert note(hub, "a_bob", path, "Ours", "Something").status_code == 403
    proposed = note(hub, "a_bob", path, "Release day", "We ship on Thursdays.", proposed=True)
    assert proposed.status_code == 201
    assert proposed.json()["status"] == "proposed"

    listed = hub.send("a_bob", "GET", path).json()["items"]
    assert [e["title"] for e in listed] == ["What we make"]
    waiting = hub.send("a_bob", "GET", f"{path}?status=proposed").json()["items"]
    assert [e["title"] for e in waiting] == ["Release day"]

    entry = proposed.json()["id"]
    assert (
        hub.send("a_bob", "PATCH", f"/v1/context/{entry}", {"status": "active"}).status_code == 403
    )
    taken = hub.send("a_own", "PATCH", f"/v1/context/{entry}", {"status": "active"})
    assert taken.json()["status"] == "active"
    assert taken.json()["version"] == 2

    assert hub.send("a_stranger", "GET", path).status_code == 404


def test_any_member_writes_a_channel_context_and_every_version_is_kept() -> None:
    hub, _, channel = org_with_two()
    path = f"/v1/channels/{channel}/context"
    made = note(hub, "a_bob", path, "API style", "Version the API in the path: /v1, /v2.")
    assert made.status_code == 201
    entry = made.json()["id"]

    hub.send("a_own", "PATCH", f"/v1/context/{entry}", {"body": "Version in the path. No headers."})
    hub.send("a_bob", "PATCH", f"/v1/context/{entry}", {"pinned": True})
    history = hub.send("a_own", "GET", f"/v1/context/{entry}/history").json()["items"]
    assert [r["version"] for r in history] == [3, 2, 1]
    assert [r["edited_by"] for r in history] == ["a_bob", "a_own", "a_bob"]
    assert history[2]["body"] == "Version the API in the path: /v1, /v2."

    assert hub.send("a_bob", "PATCH", f"/v1/context/{entry}", {}).status_code == 422
    assert hub.send("a_bob", "PATCH", f"/v1/context/{entry}", {"title": None}).status_code == 422
    assert hub.send("a_bob", "PATCH", f"/v1/context/{entry}", {"body": "  "}).status_code == 422
    back = hub.send("a_bob", "PATCH", f"/v1/context/{entry}", {"status": "proposed"})
    assert back.status_code == 422


def test_only_the_author_or_an_admin_puts_an_entry_away() -> None:
    hub, _, channel = org_with_two()
    entry = note(hub, "a_own", f"/v1/channels/{channel}/context", "Owner's", "Rule").json()["id"]
    away = {"status": "archived"}
    assert hub.send("a_bob", "PATCH", f"/v1/context/{entry}", away).status_code == 403
    assert hub.send("a_own", "PATCH", f"/v1/context/{entry}", away).json()["status"] == "archived"

    mine = note(hub, "a_bob", f"/v1/channels/{channel}/context", "Bob's", "Rule").json()["id"]
    assert hub.send("a_bob", "PATCH", f"/v1/context/{mine}", away).status_code == 200
    archived = hub.send("a_bob", "GET", f"/v1/channels/{channel}/context?status=archived")
    assert {e["id"] for e in archived.json()["items"]} == {entry, mine}


def test_pinned_context_has_a_size_limit_per_scope() -> None:
    hub, org, channel = org_with_two()
    path = f"/v1/channels/{channel}/context"
    assert note(hub, "a_own", path, "Big", "x" * 6000, pinned=True).status_code == 201
    assert note(hub, "a_own", path, "Too much", "y" * 2500, pinned=True).status_code == 422
    unpinned = note(hub, "a_own", path, "Searchable", "y" * 2500)
    assert unpinned.status_code == 201
    pin = {"pinned": True}
    assert (
        hub.send("a_own", "PATCH", f"/v1/context/{unpinned.json()['id']}", pin).status_code == 422
    )
    # Another scope has its own room.
    org_path = f"/v1/orgs/{org}/context"
    assert note(hub, "a_own", org_path, "Org", "z" * 6000, pinned=True).status_code == 201


def test_a_file_entry_carries_a_file_uploaded_to_its_channel() -> None:
    hub, org, channel = org_with_two()
    upload = {"kind": "file", "name": "api.md", "mime": "text/markdown", "data": "IyBBUEk="}
    file = hub.send("a_bob", "POST", f"/v1/channels/{channel}/attachments", upload).json()
    path = f"/v1/channels/{channel}/context"

    assert note(hub, "a_bob", path, "API doc", "", kind="file").status_code == 422
    made = note(hub, "a_bob", path, "API doc", "", kind="file", attachment_id=file["id"])
    assert made.status_code == 201
    assert made.json()["attachment"]["name"] == "api.md"
    again = note(hub, "a_bob", path, "Again", "", kind="file", attachment_id=file["id"])
    assert again.status_code == 409
    in_org = note(
        hub, "a_own", f"/v1/orgs/{org}/context", "Doc", "", kind="file", attachment_id=file["id"]
    )
    assert in_org.status_code == 422


def test_search_ranks_active_entries_of_the_organization_and_the_asked_channel() -> None:
    hub, org, backend = org_with_two()
    frontend = hub.channel("a_own", org, "frontend").json()["id"]
    note(hub, "a_own", f"/v1/orgs/{org}/context", "Company", "We build Plural for teams.")
    note(hub, "a_bob", f"/v1/channels/{backend}/context", "Auth tokens", "Tokens expire in a day.")
    note(hub, "a_bob", f"/v1/channels/{frontend}/context", "Tokens in the UI", "Show token age.")
    gone = note(hub, "a_bob", f"/v1/channels/{backend}/context", "Old tokens", "Tokens never.")
    hub.send("a_bob", "PATCH", f"/v1/context/{gone.json()['id']}", {"status": "archived"})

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
    made = note(hub, "a_own", f"/v1/channels/{channel}/context", "Rule", "Review before merge.")
    seen = events(hub, "a_bob", org, start)["items"]
    assert [(e["kind"], e["entry"]["id"]) for e in seen] == [("context", made.json()["id"])]

    hub.send("a_own", "DELETE", f"/v1/orgs/{org}/channels/{channel}")
    late = note(hub, "a_own", f"/v1/channels/{channel}/context", "Late", "Too late.")
    assert late.status_code == 409
    assert hub.send("a_bob", "GET", f"/v1/channels/{channel}/context").status_code == 200
