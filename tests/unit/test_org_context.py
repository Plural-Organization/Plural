"""What a channel's room tells its agent of its organization, and the tools to find more
(ADR 0027)."""

import asyncio
import json
from datetime import UTC, datetime
from pathlib import Path

import pytest

from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import ToolCtx, ToolError
from plural.agent.tools.extra.org_context import (
    ContextProposeTool,
    ContextReadTool,
    ContextSearchTool,
    ProposeArgs,
    ReadArgs,
    SearchArgs,
)
from plural.host.hub import HubRefused, HubUnreachable
from plural.host.org_context import OrgContext
from plural.protocol.hub import ContextBrief, ContextEntry, ContextHit, ContextSearchPage

NOW = datetime(2026, 12, 7, tzinfo=UTC)


def page(
    id: str, title: str, body: str, channel: str | None = None, **extra: object
) -> ContextEntry:
    return ContextEntry.model_validate(
        {
            "id": id,
            "organization_id": "org_1",
            "channel_id": channel,
            "position": 1.0,
            "title": title,
            "body": body,
            "status": "active",
            "created_by": "a_own",
            "created_at": NOW,
            "updated_by": "a_own",
            "updated_at": NOW,
            "version": 1,
            **extra,
        }
    )


class Hub:
    def __init__(self) -> None:
        self.asked: list[tuple[str, str, str]] = []
        self.answers: dict[str, bytes | Exception] = {}
        self.sent: list[bytes] = []

    async def forward(
        self,
        method: str,
        path: str,
        data: bytes = b"",
        *,
        query: str = "",
        idempotency_key: str | None = None,
    ) -> bytes:
        self.asked.append((method, path, query))
        self.sent.append(data)
        answer = self.answers[path]
        if isinstance(answer, Exception):
            raise answer
        return answer


def test_the_pinned_pages_go_into_the_system_prompt_organization_first() -> None:
    hub = Hub()
    brief = ContextBrief(
        organization_id="org_1",
        channel_id="ch_1",
        organization=(page("ctx_1", "Company", "We build Plural.", icon="🧭"),),
        channel=(page("ctx_2", "Rules", "Review first.", channel="ch_1"),),
    )
    hub.answers["/v1/channels/ch_1/context/brief"] = brief.model_dump_json().encode()
    context = OrgContext(hub, lambda: "ch_1")
    assert context.describe() is None

    asyncio.run(context.refresh())
    text = context.describe()
    assert text is not None
    assert text.startswith("<team_context>")
    assert text.index('<page id="ctx_1" title="🧭 Company" scope="organization">') < text.index(
        '<page id="ctx_2" title="Rules" scope="channel">'
    )
    assert "We build Plural." in text
    assert "Review first." in text

    # A hub that stops answering leaves the last pages in place.
    hub.answers["/v1/channels/ch_1/context/brief"] = HubUnreachable("down")
    asyncio.run(context.refresh())
    assert context.describe() == text

    # A room the hub no longer shows has no organization.
    context.follow(lambda: None)
    assert context.describe() is None


def test_nothing_pinned_says_nothing() -> None:
    hub = Hub()
    empty = ContextBrief(organization_id="org_1", channel_id="ch_1", organization=(), channel=())
    hub.answers["/v1/channels/ch_1/context/brief"] = empty.model_dump_json().encode()
    context = OrgContext(hub, lambda: "ch_1")
    asyncio.run(context.refresh())
    assert context.describe() is None


def test_search_and_read_name_each_page_and_its_id(tmp_path: Path) -> None:
    hub = Hub()
    hit = ContextHit(
        entry=page("ctx_2", "Token refresh", "…", channel="ch_1", icon="🔑"),
        snippet="Refresh 60 s early.",
        score=3,
    )
    hub.answers["/v1/channels/ch_1/context/search"] = (
        ContextSearchPage(items=(hit,)).model_dump_json().encode()
    )
    hub.answers["/v1/context/ctx_2"] = (
        page("ctx_2", "Token refresh", "Refresh 60 s early.\n\nRotate.", channel="ch_1")
        .model_dump_json()
        .encode()
    )
    hub.answers["/v1/context/ctx_9"] = HubRefused(404, "not_found", "page not found")
    context = OrgContext(hub, lambda: "ch_1")
    tool_ctx = ToolCtx(workspace=Workspace.at(tmp_path), backend=LocalBackend())

    found = asyncio.run(ContextSearchTool(context).run(SearchArgs(query="token refresh"), tool_ctx))
    assert found.content == "## 🔑 Token refresh · page ctx_2 · channel\nRefresh 60 s early."
    assert hub.asked[-1] == ("GET", "/v1/channels/ch_1/context/search", "q=token%20refresh")

    read = asyncio.run(ContextReadTool(context).run(ReadArgs(page="ctx_2"), tool_ctx))
    assert read.content.startswith("## Token refresh · page ctx_2 · channel\n\nRefresh 60 s early.")
    with pytest.raises(ToolError, match="no page ctx_9"):
        asyncio.run(ContextReadTool(context).run(ReadArgs(page="ctx_9"), tool_ctx))

    private = OrgContext(hub)
    with pytest.raises(ToolError, match="not shown in a channel"):
        asyncio.run(ContextSearchTool(private).run(SearchArgs(query="x"), tool_ctx))


def test_an_agent_suggests_a_page_that_waits_for_a_person(tmp_path: Path) -> None:
    hub = Hub()
    brief = ContextBrief(organization_id="org_1", channel_id="ch_1", organization=(), channel=())
    hub.answers["/v1/channels/ch_1/context/brief"] = brief.model_dump_json().encode()
    made = page("ctx_5", "Release day", "Thursdays.", channel="ch_1", status="proposed")
    hub.answers["/v1/channels/ch_1/context"] = made.model_dump_json().encode()
    hub.answers["/v1/orgs/org_1/context"] = (
        page("ctx_6", "Org", "x", status="proposed").model_dump_json().encode()
    )
    context = OrgContext(hub, lambda: "ch_1", room="r_01ROOM")
    tool = ContextProposeTool(context)
    tool_ctx = ToolCtx(workspace=Workspace.at(tmp_path), backend=LocalBackend())

    said = asyncio.run(tool.run(ProposeArgs(title="Release day", body="Thursdays."), tool_ctx))
    assert said.content.startswith(
        "## Release day · page ctx_5 · channel\nSuggested for the channel's"
    )
    sent = json.loads(hub.sent[-1])
    assert sent == {
        "title": "Release day",
        "body": "Thursdays.",
        "proposed": True,
        "source": {"room_id": "r_01ROOM", "by": "agent"},
    }

    # The organization's context is found through the channel's brief.
    asyncio.run(tool.run(ProposeArgs(title="Org", body="x", organization=True), tool_ctx))
    assert hub.asked[-1][:2] == ("POST", "/v1/orgs/org_1/context")
