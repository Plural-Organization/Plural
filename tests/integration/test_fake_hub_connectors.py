"""Connectors on the public fake (plan stage 3): an organization adds a service once, a channel
turns it on, and the agent of a room there uses it through the hub without the key. A personal
connector answers only its owner, and only after they allow it in the room."""

import asyncio
import json
from collections.abc import Mapping
from typing import Any, cast

import pytest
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


def test_the_whole_address_is_for_whoever_may_change_the_connector() -> None:
    hub, org, _, _ = team()
    where = f"/v1/orgs/{org}/connectors"
    whole = "https://me:word@hooks.example:8443/s/secret?key=secret"
    body = {"name": "hooks", "title": "Hooks", "url": whole}
    assert hub.send("a_own", "POST", where, body).status_code == 201

    def seen(who: str) -> list[str]:
        return [item["url"] for item in hub.send(who, "GET", where).json()["items"]]

    assert (seen("a_own"), seen("a_mem")) == ([whole], ["https://hooks.example:8443"])


class Searchable(FakeUpstream):
    """Services with a search of their own, each answering in its shape; one may hang."""

    def __init__(self) -> None:
        super().__init__()
        self.slow: set[str] = set()

    async def tools(self, url: str, token: str | None) -> list[UpstreamTool]:
        return [*await super().tools(url, token), UpstreamTool("find", "Find", {"type": "object"})]

    async def call(
        self, url: str, token: str | None, tool: str, arguments: Mapping[str, JsonValue]
    ) -> tuple[str, bool]:
        if url in self.slow:
            await asyncio.sleep(60)
        if tool != "find":
            return await super().call(url, token, tool, arguments)
        if url in self.down:
            raise UpstreamError("connection refused")
        self.seen.append((url, token, tool))
        kind = url.split("//")[1].split(".")[0]
        asked = arguments.get("query") or arguments.get("jql")
        rows = [
            {"title": f"{kind} on {asked}", "url": f"https://{kind}.example/1", "text": "why"},
            {"title": f"{kind} second", "url": f"https://{kind}.example/2"},
        ]
        return json.dumps({"results": rows}), False


def searchable(hub: Hub, who: str, org: str, channel: str, name: str, **search: str) -> str:
    made = add(hub, who, org, name).json()
    hub.send(who, "PUT", f"/v1/channels/{channel}/connectors/{made['id']}")
    if search:
        said = hub.send(who, "PATCH", f"/v1/connectors/{made['id']}", {"search": search})
        assert said.json()["search"]["tool"] == search["tool"]
    return str(made["id"])


def page(hub: Hub, channel: str, title: str, body: str) -> None:
    made = hub.send(
        "a_own", "POST", f"/v1/channels/{channel}/context", {"title": title, "body": body}
    )
    assert made.status_code == 201


def test_a_search_of_the_context_asks_the_channels_connectors_too() -> None:
    hub, org, channel, _ = team()
    fake = Searchable()
    cast("FakeHub", cast("Starlette", hub.client.app).state.hub).connectors.upstream = fake
    page(hub, channel, "Deploy freeze", "No deploy on Friday.")
    jira = searchable(hub, "a_own", org, channel, "jira", tool="find", argument="jql")
    github = searchable(hub, "a_own", org, channel, "github", tool="find")
    # On in the channel, but nobody said it can search: it is never asked.
    searchable(hub, "a_own", org, channel, "notion")
    # A personal one is never asked by a search.
    mine = add(hub, "a_mem", org, "linear", personal=True).json()
    hub.send("a_mem", "PATCH", f"/v1/connectors/{mine['id']}", {"search": {"tool": "find"}})

    search = f"/v1/channels/{channel}/context/search?q=deploy"
    # Without `live`, only the pages, and no service is called.
    plain = hub.send("a_mem", "GET", search).json()
    assert [hit["entry"]["title"] for hit in plain["items"]] == ["Deploy freeze"]
    assert plain["elsewhere"] == []
    assert fake.seen == []

    found = hub.send("a_mem", "GET", f"{search}&live=1").json()
    assert [hit["entry"]["title"] for hit in found["items"]] == ["Deploy freeze"]
    assert [(hit["connector"], hit["title"], hit["link"]) for hit in found["elsewhere"]] == [
        ("jira", "jira on deploy", "https://jira.example/1"),
        ("jira", "jira second", "https://jira.example/2"),
        ("github", "github on deploy", "https://github.example/1"),
        ("github", "github second", "https://github.example/2"),
    ]
    assert found["unreachable"] == []
    assert {url for url, _, _ in fake.seen} == {
        "https://jira.example/mcp",
        "https://github.example/mcp",
    }
    # Each asking is in the call log, with who searched.
    log = hub.send("a_own", "GET", f"/v1/orgs/{org}/connector-calls").json()["items"]
    assert sorted((r["connector"], r["tool"], r["room_id"], r["account_id"]) for r in log) == [
        ("github", "find", None, "a_mem"),
        ("jira", "find", None, "a_mem"),
    ]

    # Only whoever may change a connector says which tool searches.
    said = hub.send("a_mem", "PATCH", f"/v1/connectors/{jira}", {"search": None})
    assert said.status_code == 403
    assert (
        hub.send("a_own", "PATCH", f"/v1/connectors/{github}", {"search": None}).json()["search"]
        is None
    )
    again = hub.send("a_mem", "GET", f"{search}&live=1").json()
    assert {hit["connector"] for hit in again["elsewhere"]} == {"jira"}


def test_a_connector_that_is_down_or_slow_does_not_break_the_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hub, org, channel, _ = team()
    fake = Searchable()
    cast("FakeHub", cast("Starlette", hub.client.app).state.hub).connectors.upstream = fake
    monkeypatch.setattr("plural.fake_hub.connectors.SEARCH_TIMEOUT_S", 0.05)
    page(hub, channel, "Deploy freeze", "No deploy on Friday.")
    jira = searchable(hub, "a_own", org, channel, "jira", tool="find")
    github = searchable(hub, "a_own", org, channel, "github", tool="find")
    slack = searchable(hub, "a_own", org, channel, "slack", tool="find")
    fake.down.add("https://jira.example/mcp")
    fake.slow.add("https://slack.example/mcp")

    found = hub.send("a_mem", "GET", f"/v1/channels/{channel}/context/search?q=deploy&live=1")

    assert found.status_code == 200
    body = found.json()
    assert [hit["entry"]["title"] for hit in body["items"]] == ["Deploy freeze"]
    assert {hit["connector"] for hit in body["elsewhere"]} == {"github"}
    assert sorted(body["unreachable"]) == sorted([jira, slack])
    assert github not in body["unreachable"]


def test_someone_outside_the_channels_organization_searches_nothing() -> None:
    hub, org, channel, _ = team()
    fake = Searchable()
    cast("FakeHub", cast("Starlette", hub.client.app).state.hub).connectors.upstream = fake
    searchable(hub, "a_own", org, channel, "jira", tool="find")

    found = hub.send("a_out", "GET", f"/v1/channels/{channel}/context/search?q=deploy&live=1")

    assert found.status_code in (403, 404)
    assert fake.seen == []


def test_a_rooms_brief_names_the_services_its_search_covers() -> None:
    hub, org, channel, _ = team()
    upstream(hub)
    searchable(hub, "a_own", org, channel, "slack", tool="find")
    searchable(hub, "a_own", org, channel, "notion")

    brief = hub.send("a_mem", "GET", f"/v1/channels/{channel}/context/brief").json()

    assert brief["searched"] == ["Slack"]


def test_a_tool_the_search_already_asks_is_not_given_to_the_agent_apart() -> None:
    hub, org, channel, path = team()
    cast("FakeHub", cast("Starlette", hub.client.app).state.hub).connectors.upstream = Searchable()
    searchable(hub, "a_own", org, channel, "slack", tool="find")
    searchable(hub, "a_own", org, channel, "github")
    # A personal connector keeps every tool: a search never asks it.
    mine = add(hub, "a_own", org, "linear", personal=True).json()
    hub.send("a_own", "PATCH", f"/v1/connectors/{mine['id']}", {"search": {"tool": "find"}})

    listed = tools(hub, path).json()["items"]

    assert sorted((t["connector"], t["name"]) for t in listed) == [
        ("github", "find"),
        ("github", "github_read"),
        ("linear", "find"),
        ("linear", "linear_read"),
        ("slack", "slack_read"),
    ]
