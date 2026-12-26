"""Organization rules of the Hub contract (ADR 0023, ADR 0024), on the public fake."""

from datetime import UTC, datetime, timedelta
from typing import Any

from starlette.testclient import TestClient

from plural.fake_hub import create_app

START = datetime(2026, 12, 3, 12, 0, tzinfo=UTC)
RELAY = "wss://relay.test"


class Hub:
    def __init__(self) -> None:
        self.now = START
        self.client = TestClient(create_app(clock=lambda: self.now, relays=(RELAY,)))
        self.keys = 0

    def send(
        self, who: str, method: str, path: str, body: object = None, machine: str | None = None
    ) -> Any:
        self.keys += 1
        headers = {"x-plural-fake-account": who, "idempotency-key": f"request-{self.keys:05d}"}
        if machine is not None:
            headers["x-plural-fake-machine"] = machine
        return self.client.request(method, path, headers=headers, json=body)

    def org(self, owner: str, name: str = "Acme") -> str:
        return self.send(owner, "POST", "/v1/orgs", {"name": name}).json()["organization"]["id"]

    def view(self, who: str, org: str) -> Any:
        items = self.send(who, "GET", "/v1/orgs").json()["items"]
        return next(item for item in items if item["organization"]["id"] == org)

    def invite(self, who: str, org: str, **body: object) -> Any:
        return self.send(who, "POST", f"/v1/orgs/{org}/invites", body)

    def join(self, who: str, code: str) -> Any:
        return self.send(who, "POST", f"/v1/invites/{code}/accept", {"name": who})

    def add(self, owner: str, org: str, who: str, **body: object) -> None:
        assert self.join(who, self.invite(owner, org, **body).json()["code"]).status_code == 200

    def channel(self, who: str, org: str, name: str = "general") -> Any:
        return self.send(who, "POST", f"/v1/orgs/{org}/channels", {"name": name})

    def publish(self, who: str, channel: str, room: str, status: str = "idle") -> Any:
        body = {"host_machine": f"m_{who[2:]}", "status": status}
        path = f"/v1/channels/{channel}/rooms/{room}"
        return self.send(who, "PUT", path, body, machine=f"m_{who[2:]}")

    def members(self, who: str, org: str) -> dict[str, Any]:
        items = self.send(who, "GET", f"/v1/orgs/{org}/members").json()["items"]
        return {item["account_id"]: item for item in items}

    def member(self, who: str, org: str, target: str, **body: object) -> Any:
        return self.send(who, "PATCH", f"/v1/orgs/{org}/members/{target}", body)

    def remove(self, who: str, org: str, target: str) -> Any:
        return self.send(who, "DELETE", f"/v1/orgs/{org}/members/{target}")


def code(reply: Any) -> str:
    return reply.json()["error"]["code"]


def test_the_trial_is_for_the_first_organization_needs_a_second_person_and_ends() -> None:
    hub = Hub()
    first, second = hub.org("a_own", "first"), hub.org("a_own", "second")

    own = hub.invite("a_own", first).json()
    assert hub.join("a_own", own["code"]).status_code == 200
    assert hub.view("a_own", first)["organization"]["trial_started_at"] is None
    assert hub.join("a_col", own["code"]).status_code == 200, "a member does not use it up"

    during = hub.view("a_own", first)["organization"]
    assert during["trial_started_at"] is not None
    assert during["entitlements"]["channel_limit"] is None

    hub.add("a_own", second, "a_col")
    assert hub.view("a_own", second)["organization"]["trial_started_at"] is None

    hub.now += timedelta(days=15)
    after = hub.view("a_own", first)["organization"]
    assert after["entitlements"]["channel_limit"] == 2
    assert after["entitlements"]["full_storage"] is False


def test_over_the_free_limits_nothing_new_is_published_until_room_is_made() -> None:
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_col")
    # With the #general every organization starts with, three channels: one over the free two.
    channels = [hub.channel("a_own", org, name).json()["id"] for name in ("a", "b")]
    assert hub.publish("a_own", channels[0], "r_one").status_code == 201

    hub.now += timedelta(days=15)
    assert code(hub.publish("a_own", channels[0], "r_one", "running")) == "over_limit"
    assert len(hub.send("a_own", "GET", f"/v1/channels/{channels[0]}/rooms").json()["items"]) == 1

    assert hub.send("a_col", "DELETE", f"/v1/orgs/{org}/channels/{channels[1]}").status_code == 403
    assert hub.send("a_own", "DELETE", f"/v1/orgs/{org}/channels/{channels[1]}").status_code == 204
    assert hub.publish("a_own", channels[0], "r_one", "running").status_code == 200
    assert code(hub.publish("a_own", channels[1], "r_two")) == "channel_archived"


def test_an_archived_room_is_read_only() -> None:
    hub = Hub()
    org = hub.org("a_own")
    channel = hub.channel("a_own", org).json()["id"]
    assert hub.publish("a_own", channel, "r_one").status_code == 201
    assert hub.publish("a_own", channel, "r_one", "archived").status_code == 200
    assert code(hub.publish("a_own", channel, "r_one")) == "room_archived"


def test_a_contributor_seat_becomes_active_with_the_first_shared_room() -> None:
    hub = Hub()
    org = hub.org("a_own")
    channel = hub.channel("a_own", org).json()["id"]
    hub.add("a_own", org, "a_dev", billing_role="contributor")
    assert hub.members("a_own", org)["a_own"]["seat_status"] == "inactive"
    assert hub.members("a_own", org)["a_dev"]["seat_status"] == "inactive"
    assert hub.publish("a_dev", channel, "r_dev").status_code == 201
    assert hub.members("a_own", org)["a_dev"]["seat_status"] == "active"


def test_a_demoted_contributor_can_still_archive_their_own_room() -> None:
    hub = Hub()
    org = hub.org("a_own")
    channel = hub.channel("a_own", org).json()["id"]
    hub.add("a_own", org, "a_dev", billing_role="contributor")
    assert hub.publish("a_dev", channel, "r_dev").status_code == 201
    assert hub.member("a_own", org, "a_dev", billing_role="guest").status_code == 200

    assert code(hub.publish("a_dev", channel, "r_dev", "running")) == "contributor_required"
    renamed = {"host_machine": "m_dev", "status": "archived", "title": "New"}
    path = f"/v1/channels/{channel}/rooms/r_dev"
    archived = hub.send("a_dev", "PUT", path, renamed, machine="m_dev")
    assert (archived.json()["status"], archived.json()["title"]) == ("archived", None)
    assert hub.members("a_own", org)["a_dev"]["seat_status"] == "none"


def test_roles_only_the_owner_grants_them_and_there_is_always_one_owner() -> None:
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_adm", role="admin")
    hub.add("a_own", org, "a_mem")
    hub.add("a_own", org, "a_two")

    assert hub.invite("a_adm", org, role="admin").status_code == 403
    assert hub.member("a_adm", org, "a_mem", role="admin").status_code == 403
    assert hub.member("a_mem", org, "a_two", billing_role="contributor").status_code == 403
    assert hub.member("a_adm", org, "a_own", billing_role="guest").status_code == 403
    assert hub.member("a_adm", org, "a_mem", billing_role="contributor").status_code == 200
    assert hub.member("a_own", org, "a_own", role="member").status_code == 409
    assert hub.member("a_own", org, "a_mem").status_code == 422

    assert code(hub.remove("a_own", org, "a_own")) == "owner_required"
    assert hub.remove("a_adm", org, "a_own").status_code == 403
    assert hub.remove("a_mem", org, "a_two").status_code == 403

    assert hub.member("a_own", org, "a_adm", role="owner").status_code == 200
    roles = {account: member["role"] for account, member in hub.members("a_mem", org).items()}
    assert roles == {"a_own": "admin", "a_adm": "owner", "a_mem": "member", "a_two": "member"}

    assert hub.remove("a_mem", org, "a_mem").status_code == 204, "anyone may leave"
    assert hub.send("a_mem", "GET", f"/v1/orgs/{org}/members").status_code == 404


def test_the_contributor_limit_holds_when_a_billing_role_changes() -> None:
    hub = Hub()
    hub.org("a_own", "first")
    other = hub.org("a_own", "second")  # no trial: the free limits apply
    for who in ("a_one", "a_two", "a_tri"):
        hub.add("a_own", other, who)
    assert hub.member("a_own", other, "a_one", billing_role="contributor").status_code == 200
    assert hub.member("a_own", other, "a_two", billing_role="contributor").status_code == 200
    refused = hub.member("a_own", other, "a_tri", billing_role="contributor")
    assert code(refused) == "contributor_limit"


def test_removing_a_member_archives_their_rooms_and_revokes_their_invites() -> None:
    hub = Hub()
    org = hub.org("a_own")
    channel = hub.channel("a_own", org).json()["id"]
    hub.add("a_own", org, "a_adm", role="admin", billing_role="contributor")
    assert hub.publish("a_adm", channel, "r_theirs").status_code == 201
    kept = hub.invite("a_adm", org, max_uses=5).json()["code"]

    assert hub.remove("a_own", org, "a_adm").status_code == 204
    rooms = hub.send("a_own", "GET", f"/v1/channels/{channel}/rooms").json()["items"]
    assert [(room["id"], room["status"]) for room in rooms] == [("r_theirs", "archived")]
    assert hub.join("a_adm", kept).status_code == 404
    assert hub.publish("a_adm", channel, "r_theirs").status_code == 404


def test_what_others_took_away_does_not_come_back_by_the_same_invite() -> None:
    hub = Hub()
    org = hub.org("a_own")

    def came(who: str, **body: object) -> str:
        link = hub.invite("a_own", org, max_uses=9, **body).json()["code"]
        assert hub.join(who, link).status_code == 200
        return link

    link = came("a_one")
    assert hub.remove("a_one", org, "a_one").status_code == 204
    assert hub.join("a_one", link).status_code == 200, "whoever left may come back"
    assert hub.remove("a_own", org, "a_one").status_code == 204
    assert hub.join("a_one", link).status_code == 404

    link = came("a_dev", billing_role="contributor")
    assert hub.member("a_own", org, "a_dev", billing_role="guest").status_code == 200
    assert hub.join("a_new", link).status_code == 404
    link = came("a_gst")
    assert hub.member("a_own", org, "a_gst", billing_role="contributor").status_code == 200
    assert hub.member("a_own", org, "a_gst", billing_role="guest").status_code == 200
    assert hub.join("a_new", link).status_code == 200

    assert hub.send("a_own", "DELETE", f"/v1/orgs/{org}").status_code == 204


def test_a_demoted_admin_leaves_no_working_invite_behind() -> None:
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_adm", role="admin")
    kept = hub.invite("a_adm", org).json()["code"]
    assert hub.member("a_own", org, "a_adm", role="member").status_code == 200
    assert hub.join("a_new", kept).status_code == 404


def test_invites_have_a_use_limit_can_be_listed_without_codes_and_revoked() -> None:
    hub = Hub()
    org = hub.org("a_own")
    made = hub.invite("a_own", org, max_uses=2).json()
    assert hub.join("a_one", made["code"]).status_code == 200
    listed = hub.send("a_own", "GET", f"/v1/orgs/{org}/invites").json()["items"]
    assert [(item["id"], item["uses"], item["max_uses"]) for item in listed] == [(made["id"], 1, 2)]
    assert "code" not in listed[0]
    assert hub.members("a_own", org)["a_one"]["invite_id"] == made["id"]
    assert hub.send("a_one", "GET", f"/v1/orgs/{org}/invites").status_code == 403

    assert hub.join("a_two", made["code"]).status_code == 200
    assert hub.join("a_tri", made["code"]).status_code == 404

    other = hub.invite("a_own", org).json()
    path = f"/v1/orgs/{org}/invites/{other['id']}"
    assert hub.send("a_own", "DELETE", path).status_code == 204
    assert hub.join("a_tri", other["code"]).status_code == 404


def test_an_invite_expires_when_its_creator_said() -> None:
    hub = Hub()
    org = hub.org("a_own")
    short = hub.invite("a_own", org, expires_in_days=1).json()["code"]
    hub.now += timedelta(days=2)
    assert hub.join("a_new", short).status_code == 404
    assert hub.send("a_own", "GET", f"/v1/orgs/{org}/invites").json()["items"] == []


def test_an_invite_shows_where_it_leads_without_spending_a_use() -> None:
    hub = Hub()
    org = hub.org("a_own", "Acme")
    made = hub.invite("a_own", org, max_uses=1).json()
    seen = hub.send("a_new", "GET", f"/v1/invites/{made['code']}")
    assert seen.status_code == 200
    assert seen.json()["organization_id"] == org
    assert seen.json()["name"] == "Acme"
    assert seen.json()["member"] is False
    assert hub.send("a_own", "GET", f"/v1/invites/{made['code']}").json()["member"] is True
    nobody = hub.client.get(f"/v1/invites/{made['code']}")
    assert (nobody.json()["name"], nobody.json()["member"]) == ("Acme", False)
    assert hub.join("a_new", made["code"]).status_code == 200
    assert hub.send("a_oth", "GET", f"/v1/invites/{made['code']}").status_code == 404
    assert hub.send("a_oth", "GET", "/v1/invites/not-a-code-at-all").status_code == 404


def test_an_organization_cannot_revoke_anothers_invite() -> None:
    hub = Hub()
    mine, theirs = hub.org("a_own"), hub.org("a_oth")
    invite = hub.invite("a_oth", theirs).json()
    path = f"/v1/orgs/{mine}/invites/{invite['id']}"
    assert hub.send("a_own", "DELETE", path).status_code == 404
    assert hub.join("a_new", invite["code"]).status_code == 200


def test_only_the_owner_renames() -> None:
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_adm", role="admin")
    assert hub.send("a_adm", "PATCH", f"/v1/orgs/{org}", {"name": "Mine"}).status_code == 403
    renamed = hub.send("a_own", "PATCH", f"/v1/orgs/{org}", {"name": "Better"})
    assert renamed.json()["organization"]["name"] == "Better"


def test_a_logo_is_a_small_raster_picture_the_owner_sets_and_removes() -> None:
    hub = Hub()
    org = hub.org("a_own")
    path = f"/v1/orgs/{org}"
    logo = "data:image/webp;base64,UklGRg=="
    assert hub.send("a_own", "PATCH", path, {"logo": logo}).status_code == 200
    # A change that does not name the logo keeps it.
    renamed = hub.send("a_own", "PATCH", path, {"name": "Better"}).json()["organization"]
    assert (renamed["name"], renamed["logo"]) == ("Better", logo)
    refused: list[dict[str, Any]] = [
        {},
        {"name": None},
        {"logo": "https://example.test/logo.png"},
        {"logo": "https://cdn.plrl.host/img/short.webp"},
        {"logo": "data:image/svg+xml;base64,PHN2Zz4="},
        {"logo": f'{logo}"><script>'},
        {"logo": "data:image/png;base64," + "A" * 48_000},
    ]
    for body in refused:
        assert hub.send("a_own", "PATCH", path, body).status_code == 422, body
    assert hub.view("a_own", org)["organization"]["logo"] == logo
    # The link a hub with a CDN answers with is a picture too, and so is sent back as it is.
    link = "https://cdn.plrl.host/img/" + "a" * 32 + ".webp"
    assert hub.send("a_own", "PATCH", path, {"logo": link}).status_code == 200
    assert hub.view("a_own", org)["organization"]["logo"] == link
    removed = hub.send("a_own", "PATCH", path, {"logo": None}).json()["organization"]
    assert removed["logo"] is None


def test_the_owner_dresses_the_organization_with_a_banner_and_a_description() -> None:
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_bob")
    path = f"/v1/orgs/{org}"
    assert hub.view("a_own", org)["organization"]["banner_color"] == "#743ed8"
    banner = "data:image/webp;base64,UklGRg=="
    dressed = {"description": "We build Plural", "banner_color": "#2f9e6e", "banner_image": banner}
    assert hub.send("a_bob", "PATCH", path, dressed).status_code == 403
    assert hub.send("a_own", "PATCH", path, dressed).status_code == 200
    seen = hub.view("a_bob", org)["organization"]
    assert {key: seen[key] for key in dressed} == dressed
    for body in ({"banner_color": None}, {"banner_color": "green"}, {"description": "x" * 301}):
        assert hub.send("a_own", "PATCH", path, body).status_code == 422, body
    bare = {"description": None, "banner_image": None}
    cleared = hub.send("a_own", "PATCH", path, bare).json()["organization"]
    assert (cleared["description"], cleared["banner_image"], cleared["banner_color"]) == (
        None,
        None,
        "#2f9e6e",
    )


def test_lists_come_in_pages_that_survive_a_removal() -> None:
    hub = Hub()
    org = hub.org("a_own")
    for index in range(4):
        hub.add("a_own", org, f"a_p{index}")
    path = f"/v1/orgs/{org}/members?limit=2"
    first = hub.send("a_own", "GET", path).json()
    seen = [item["account_id"] for item in first["items"]]
    assert hub.remove("a_own", org, seen[1]).status_code == 204
    cursor = first["next_cursor"]
    while cursor is not None:
        page = hub.send("a_own", "GET", f"{path}&cursor={cursor}").json()
        seen += [item["account_id"] for item in page["items"]]
        cursor = page["next_cursor"]
    assert sorted(seen) == ["a_own", "a_p0", "a_p1", "a_p2", "a_p3"]
    assert hub.send("a_own", "GET", f"/v1/orgs/{org}/members?limit=101").status_code == 400
    assert hub.send("a_own", "GET", f"/v1/orgs/{org}/members?cursor=nonsense").status_code == 400

    for index in range(101):
        assert hub.channel("a_own", org, f"c{index}").status_code == 201
    listed = hub.send("a_own", "GET", f"/v1/orgs/{org}/channels")
    assert listed.status_code == 200
    assert len(listed.json()["items"]) == 100
    assert listed.json()["next_cursor"] is not None


def test_a_new_organization_starts_with_general() -> None:
    hub = Hub()
    org = hub.org("a_own")
    channels = hub.send("a_own", "GET", f"/v1/orgs/{org}/channels").json()["items"]
    assert [c["name"] for c in channels] == ["general"]


def test_a_hub_without_payments_says_which_limits_apply_and_sells_nothing() -> None:
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_mem")
    path = f"/v1/orgs/{org}/billing"
    found = hub.send("a_own", "GET", path).json()
    assert (found["available"], found["subscription"]) == (False, None)
    assert found["source"] in ("free", "trial")
    assert found["rooms"] == 0
    assert hub.send("a_mem", "GET", path).status_code == 403
    reply = hub.send("a_own", "POST", f"{path}/checkout", {"interval": "month"})
    assert (reply.status_code, reply.json()["error"]["code"]) == (503, "billing_off")
    assert hub.send("a_mem", "POST", f"{path}/portal").status_code == 403
