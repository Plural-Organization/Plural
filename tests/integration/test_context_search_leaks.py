"""What the team's context must never hand over (ADR 0027): a search, a read and the pinned brief
answer only people of the organization, only from the scope asked, and only from pages in use."""

from typing import Any

from tests.integration.test_fake_hub_chat import org_with_two
from tests.integration.test_fake_hub_context import change, page

SECRET = "The salary budget for Q1 is 40 million tenge."


def titles(reply: Any) -> list[str]:
    return [hit["entry"]["title"] for hit in reply.json()["items"]]


def test_someone_outside_the_organization_gets_nothing() -> None:
    hub, org, channel = org_with_two()
    made = page(hub, "a_bob", f"/v1/channels/{channel}/context", "Salaries", SECRET, pinned=True)
    entry = made.json()["id"]

    asked = (
        f"/v1/orgs/{org}/context/search?q=salary",
        f"/v1/channels/{channel}/context/search?q=salary",
        f"/v1/channels/{channel}/context/brief",
        f"/v1/channels/{channel}/context",
        f"/v1/orgs/{org}/context",
        f"/v1/context/{entry}",
        f"/v1/context/{entry}/history",
    )
    for path in asked:
        reply = hub.send("a_stranger", "GET", path)
        assert reply.status_code == 404, path
        assert "salary" not in reply.text.lower(), path


def test_a_member_who_was_removed_finds_nothing_from_then_on() -> None:
    hub, org, channel = org_with_two()
    made = page(hub, "a_own", f"/v1/channels/{channel}/context", "Salaries", SECRET, pinned=True)
    entry = made.json()["id"]
    search = f"/v1/channels/{channel}/context/search?q=salary"
    assert titles(hub.send("a_bob", "GET", search)) == ["Salaries"]

    assert hub.remove("a_own", org, "a_bob").status_code in (200, 204)

    for path in (
        search,
        f"/v1/orgs/{org}/context/search?q=salary",
        f"/v1/channels/{channel}/context/brief",
        f"/v1/context/{entry}",
    ):
        reply = hub.send("a_bob", "GET", path)
        assert reply.status_code == 404, path
        assert "salary" not in reply.text.lower(), path


def test_another_organizations_pages_are_never_found() -> None:
    hub, org, channel = org_with_two()
    page(hub, "a_own", f"/v1/channels/{channel}/context", "Ours", "Deploy on Thursdays.")
    other = hub.org("a_eve", "Rival")
    theirs = hub.channel("a_eve", other).json()["id"]
    page(hub, "a_eve", f"/v1/orgs/{other}/context", "Theirs", "Deploy on Fridays, salary 1.")
    page(hub, "a_eve", f"/v1/channels/{theirs}/context", "Theirs too", "Deploy at night.")

    assert titles(hub.send("a_bob", "GET", f"/v1/orgs/{org}/context/search?q=deploy")) == ["Ours"]
    found = hub.send("a_bob", "GET", f"/v1/channels/{channel}/context/search?q=deploy")
    assert titles(found) == ["Ours"]
    # Asking for their channel inside our organization is not a way in either.
    crossed = hub.send("a_bob", "GET", f"/v1/orgs/{org}/context/search?q=deploy&channel={theirs}")
    assert crossed.status_code == 404
    assert (
        hub.send("a_bob", "GET", f"/v1/channels/{theirs}/context/search?q=deploy").status_code
        == 404
    )


def test_a_room_of_one_channel_does_not_find_another_channels_pages() -> None:
    hub, org, backend = org_with_two()
    finance = hub.channel("a_own", org, "finance").json()["id"]
    page(hub, "a_own", f"/v1/channels/{finance}/context", "Salaries", SECRET)
    page(hub, "a_own", f"/v1/channels/{backend}/context", "Backend pay", "Salary of the API: none.")

    found = hub.send("a_bob", "GET", f"/v1/channels/{backend}/context/search?q=salary")

    assert titles(found) == ["Backend pay"]
    assert "40 million" not in found.text


def test_pages_put_away_suggested_or_deleted_are_not_found() -> None:
    hub, _, channel = org_with_two()
    path = f"/v1/channels/{channel}/context"
    kept = page(hub, "a_bob", path, "Kept", "salary kept").json()["id"]
    archived = page(hub, "a_bob", path, "Archived", "salary archived").json()["id"]
    page(hub, "a_bob", path, "Suggested", "salary suggested", proposed=True)
    deleted = page(hub, "a_bob", path, "Deleted", "salary deleted").json()["id"]
    change(hub, "a_bob", archived, status="archived")
    change(hub, "a_bob", deleted, status="archived")
    assert hub.send("a_bob", "DELETE", f"/v1/context/{deleted}").status_code in (200, 204)

    found = hub.send("a_bob", "GET", f"{path}/search?q=salary")

    assert [hit["entry"]["id"] for hit in found.json()["items"]] == [kept]
