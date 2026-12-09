"""Connectors on the public fake (plan stage 3): an organization adds a service once, a channel
turns it on, and the agent of a room there uses it through the hub without the key. A personal
connector answers only its owner, and only after they allow it in the room."""

from collections.abc import Mapping
from typing import Any, cast

from pydantic import JsonValue
from starlette.applications import Starlette
from tests.integration.test_fake_hub_orgs import Hub, code
from tests.integration.test_fake_hub_passes import team

from plural.fake_hub.app import FakeHub
from plural.fake_hub.connectors import UpstreamError, UpstreamTool


class FakeUpstream:
    """An MCP server per address, recording the key each call came with."""

    def __init__(self) -> None:
        self.seen: list[tuple[str, str | None, str]] = []
        self.down: set[str] = set()

    async def tools(self, url: str, token: str | None) -> list[UpstreamTool]:
        if url in self.down:
            raise UpstreamError("connection refused")
        kind = url.split("//")[1].split(".")[0]
        return [UpstreamTool(f"{kind}_read", f"Read from {kind}", {"type": "object"})]

    async def call(
        self, url: str, token: str | None, tool: str, arguments: Mapping[str, JsonValue]
    ) -> tuple[str, bool]:
        if url in self.down:
            raise UpstreamError("connection refused")
        self.seen.append((url, token, tool))
        return f"{tool} said {dict(arguments)}", False


def upstream(hub: Hub) -> FakeUpstream:
    fake = FakeUpstream()
    app = cast("Starlette", hub.client.app)
    cast("FakeHub", app.state.hub).connectors.upstream = fake
    return fake


def add(hub: Hub, who: str, org: str, name: str, *, personal: bool = False) -> Any:
    body = {
        "name": name,
        "title": name.title(),
        "url": f"https://{name}.example/mcp",
        "token": f"secret-{name}-{who}",
        "personal": personal,
    }
    return hub.send(who, "POST", f"/v1/orgs/{org}/connectors", body)


def tools(hub: Hub, path: str, *people: str) -> Any:
    query = f"?people={','.join(people)}" if people else ""
    return hub.send("a_own", "GET", f"{path}/connector-tools{query}", machine="m_own")


def call(hub: Hub, path: str, connector: str, tool: str, on_behalf: str | None = "a_own") -> Any:
    body = {"connector_id": connector, "tool": tool, "arguments": {"q": 1}, "on_behalf": on_behalf}
    return hub.send("a_own", "POST", f"{path}/connector-calls", body, machine="m_own")


def test_added_once_turned_on_in_a_channel_and_used_without_the_key() -> None:
    hub, org, channel, path = team()
    fake = upstream(hub)

    # Only owners and admins add the organization's; the key is never given back.
    assert code(add(hub, "a_mem", org, "github")) == "forbidden"
    made = add(hub, "a_own", org, "github")
    assert made.status_code == 201
    github = made.json()
    assert github["has_token"] is True
    assert "token" not in github
    assert "secret" not in made.text
    assert code(add(hub, "a_own", org, "github")) == "name_taken"
    listed = hub.send("a_mem", "GET", f"/v1/orgs/{org}/connectors").json()["items"]
    assert [item["id"] for item in listed] == [github["id"]]

    # Not on in the channel yet: the room sees no tools and may not call it.
    assert tools(hub, path).json()["items"] == []
    assert code(call(hub, path, github["id"], "github_read")) == "not_enabled"

    switch = f"/v1/channels/{channel}/connectors/{github['id']}"
    assert hub.send("a_mem", "PUT", switch).status_code == 403
    assert hub.send("a_own", "PUT", switch).json()["connectors"] == [github["id"]]

    page = tools(hub, path).json()
    assert [(t["connector"], t["name"]) for t in page["items"]] == [("github", "github_read")]
    result = call(hub, path, github["id"], "github_read")
    assert result.json() == {"text": "github_read said {'q': 1}", "is_error": False}
    # The hub called with the key; the room's host never had it.
    assert fake.seen == [("https://github.example/mcp", "secret-github-a_own", "github_read")]

    # Only the room's host calls, from its machine.
    other = {"connector_id": github["id"], "tool": "github_read"}
    assert hub.send("a_mem", "POST", f"{path}/connector-calls", other).status_code == 403

    # Admins see who called what, from where.
    log = hub.send("a_own", "GET", f"/v1/orgs/{org}/connector-calls").json()["items"]
    assert [(r["connector"], r["tool"], r["room_id"], r["ok"]) for r in log] == [
        ("github", "github_read", "r_one", True)
    ]
    assert hub.send("a_mem", "GET", f"/v1/orgs/{org}/connector-calls").status_code == 403

    # Turned off, the room loses it; removed, every channel does.
    hub.send("a_own", "DELETE", switch)
    assert tools(hub, path).json()["items"] == []
    hub.send("a_own", "PUT", switch)
    assert hub.send("a_own", "DELETE", f"/v1/connectors/{github['id']}").status_code == 204
    assert tools(hub, path).json()["items"] == []


def test_a_connector_that_does_not_answer_is_named_and_the_rest_still_work() -> None:
    hub, org, channel, path = team()
    fake = upstream(hub)
    for name in ("linear", "jira"):
        made = add(hub, "a_own", org, name).json()
        hub.send("a_own", "PUT", f"/v1/channels/{channel}/connectors/{made['id']}")
    fake.down.add("https://jira.example/mcp")
    page = tools(hub, path).json()
    assert [t["connector"] for t in page["items"]] == ["linear"]
    assert len(page["unreachable"]) == 1


def test_a_personal_connector_answers_its_owner_only_and_after_a_yes() -> None:
    hub, org, _, path = team()
    fake = upstream(hub)
    hub.add("a_own", org, "a_eve")

    slack = add(hub, "a_mem", org, "slack", personal=True).json()
    assert slack["owner_account_id"] == "a_mem"
    # Nobody else sees it listed, admins included.
    assert hub.send("a_own", "GET", f"/v1/orgs/{org}/connectors").json()["items"] == []
    # It is offered in a room only when its owner is there.
    assert tools(hub, path).json()["items"] == []
    offered = tools(hub, path, "a_mem").json()["items"]
    assert [(t["connector"], t["owner_account_id"]) for t in offered] == [("slack", "a_mem")]

    # The room's owner cannot use it for their own requests, nor for someone else's.
    assert code(call(hub, path, slack["id"], "slack_read")) == "not_yours"
    assert code(call(hub, path, slack["id"], "slack_read", on_behalf="a_eve")) == "not_yours"

    # Its owner's request: they are asked first, and only they are told.
    asked = call(hub, path, slack["id"], "slack_read", on_behalf="a_mem")
    assert code(asked) == "needs_consent"
    mine = hub.send("a_mem", "GET", f"/v1/orgs/{org}/connector-consents").json()["items"]
    assert [(c["room_id"], c["status"]) for c in mine] == [("r_one", "pending")]
    assert hub.send("a_own", "GET", f"/v1/orgs/{org}/connector-consents").json()["items"] == []
    consent = f"/v1/connector-consents/{mine[0]['id']}"
    assert hub.send("a_own", "PUT", consent).status_code == 404

    assert hub.send("a_mem", "PUT", consent).json()["status"] == "allowed"
    done = call(hub, path, slack["id"], "slack_read", on_behalf="a_mem")
    assert done.json()["text"] == "slack_read said {'q': 1}"
    assert fake.seen == [("https://slack.example/mcp", "secret-slack-a_mem", "slack_read")]

    # A no stands; and someone who leaves takes their connector with them.
    hub.send("a_mem", "DELETE", consent)
    assert code(call(hub, path, slack["id"], "slack_read", on_behalf="a_mem")) == "declined"
    hub.send("a_own", "DELETE", f"/v1/orgs/{org}/members/a_mem")
    assert tools(hub, path, "a_mem").json()["items"] == []


def test_a_connector_must_be_at_a_public_address() -> None:
    hub, org, _, _ = team()
    for url in (
        "http://127.0.0.1:8899/mcp",
        "http://localhost/mcp",
        "http://169.254.169.254/latest",
        "http://10.0.0.5/mcp",
        "http://[::ffff:127.0.0.1]/mcp",
        "https://db.internal/mcp",
    ):
        body = {"name": "x", "title": "X", "url": url, "personal": True}
        assert code(hub.send("a_mem", "POST", f"/v1/orgs/{org}/connectors", body)) == (
            "private_address"
        ), url
    assert add(hub, "a_mem", org, "tracker", personal=True).status_code == 201
