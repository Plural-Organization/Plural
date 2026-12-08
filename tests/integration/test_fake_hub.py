from datetime import UTC, datetime

from starlette.testclient import TestClient

from plural.fake_hub import create_app

NOW = datetime(2026, 12, 3, 12, 0, tzinfo=UTC)


def identity(account: str, name: str, machine: str | None = None) -> dict[str, str]:
    headers = {
        "x-plural-fake-account": account,
        "x-plural-fake-name": name,
    }
    if machine is not None:
        headers["x-plural-fake-machine"] = machine
    return headers


def test_two_accounts_share_an_organization_channel_and_room() -> None:
    owner = identity("a_owner", "Owner")
    colleague = identity("a_colleague", "Colleague")
    outsider = identity("a_outsider", "Outsider")
    host = identity("a_owner", "Owner", "m_owner")

    with TestClient(create_app(clock=lambda: NOW)) as client:
        created = client.post(
            "/v1/orgs",
            headers={**owner, "idempotency-key": "create-acme"},
            json={"name": "Acme"},
        )
        assert created.status_code == 201
        organization = created.json()["organization"]
        assert organization["plan"] == "team_free"
        assert organization["entitlements"]["channel_limit"] == 2
        assert created.json()["me"]["role"] == "owner"

        organization_id = organization["id"]
        channel_reply = client.post(
            f"/v1/orgs/{organization_id}/channels",
            headers={**owner, "idempotency-key": "create-backend"},
            json={"name": "Backend", "description": "API and data"},
        )
        assert channel_reply.status_code == 201
        channel = channel_reply.json()

        invite_reply = client.post(
            f"/v1/orgs/{organization_id}/invites",
            headers={**owner, "idempotency-key": "invite-colleague"},
            json={"billing_role": "guest"},
        )
        assert invite_reply.status_code == 201
        invite = invite_reply.json()
        joined = client.post(
            f"/v1/invites/{invite['code']}/accept",
            headers=colleague,
            json={"name": "Colleague"},
        )
        assert joined.status_code == 200
        assert joined.json()["me"]["billing_role"] == "guest"
        assert joined.json()["me"]["seat_status"] == "none"
        trial_started = joined.json()["organization"]["trial_started_at"]
        assert datetime.fromisoformat(trial_started.replace("Z", "+00:00")) == NOW

        published = client.put(
            f"/v1/channels/{channel['id']}/rooms/r_room1",
            headers=host,
            json={
                "host_machine": "m_owner",
                "title": "Ship Hub",
                "repo": "plural",
                "status": "running",
            },
        )
        assert published.status_code == 201
        assert published.json()["owner_account_id"] == "a_owner"

        visible = client.get(f"/v1/channels/{channel['id']}/rooms", headers=colleague)
        assert visible.status_code == 200
        assert [room["id"] for room in visible.json()["items"]] == ["r_room1"]

        hidden = client.get(f"/v1/channels/{channel['id']}/rooms", headers=outsider)
        assert hidden.status_code == 404
        refused = client.put(
            f"/v1/channels/{channel['id']}/rooms/r_guest",
            headers={**colleague, "x-plural-fake-machine": "m_colleague"},
            json={"host_machine": "m_colleague", "status": "running"},
        )
        assert refused.status_code == 403
        assert refused.json()["error"]["code"] == "contributor_required"


def test_private_room_shape_is_rejected_instead_of_becoming_shared() -> None:
    owner = identity("a_owner", "Owner")
    host = identity("a_owner", "Owner", "m_owner")
    with TestClient(create_app(clock=lambda: NOW)) as client:
        organization = client.post(
            "/v1/orgs",
            headers={**owner, "idempotency-key": "create-private-test"},
            json={"name": "Acme"},
        ).json()["organization"]
        channel = client.post(
            f"/v1/orgs/{organization['id']}/channels",
            headers={**owner, "idempotency-key": "create-general"},
            json={"name": "General"},
        ).json()

        refused = client.put(
            f"/v1/channels/{channel['id']}/rooms/r_private",
            headers=host,
            json={
                "host_machine": "m_owner",
                "status": "running",
                # A field the contract does not know is refused, not quietly dropped.
                "audience": "everyone",
            },
        )
        assert refused.status_code == 422
        assert refused.json()["error"]["code"] == "invalid_body"
        rooms = client.get(f"/v1/channels/{channel['id']}/rooms", headers=owner)
        assert rooms.json()["items"] == []


def test_creation_is_idempotent_and_a_reused_key_cannot_change_the_body() -> None:
    owner = identity("a_owner", "Owner")
    headers = {**owner, "idempotency-key": "same-org-request"}
    with TestClient(create_app(clock=lambda: NOW)) as client:
        first = client.post("/v1/orgs", headers=headers, json={"name": "Acme"})
        again = client.post("/v1/orgs", headers=headers, json={"name": "Acme"})
        conflict = client.post("/v1/orgs", headers=headers, json={"name": "Other"})

        assert first.status_code == again.status_code == 201
        assert first.json() == again.json()
        assert conflict.status_code == 409
        assert conflict.json()["error"]["code"] == "idempotency_conflict"
        organizations = client.get("/v1/orgs", headers=owner)
        assert len(organizations.json()["items"]) == 1


def test_fake_identity_is_explicit_and_never_defaults_to_an_account() -> None:
    with TestClient(create_app(clock=lambda: NOW)) as client:
        reply = client.get("/v1/orgs")
    assert reply.status_code == 401
    assert reply.json()["error"]["code"] == "signed_out"
