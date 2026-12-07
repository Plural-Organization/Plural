"""`context_search` and `context_read`: what the organization and the room's channel wrote down for
their agents (ADR 0027).

Pinned pages are already in the system prompt; these find and read the rest. Each page in a result
starts with a heading that names it and its id, which the room shows as the pages the answer
relied on.
"""

from typing import Final, Protocol

from pydantic import Field

from plural.agent.tools.base import ToolArgs, ToolCtx, ToolError, ToolResult, ToolSpec, TypedTool
from plural.protocol.hub import ContextEntry, ContextSearchPage
from plural.protocol.models import ToolRisk

SEARCH_TOOL: Final = "context_search"
READ_TOOL: Final = "context_read"
# A page read whole is cut here; the agent can say so and quote what it has.
READ_CHARS: Final = 20_000


class TeamContextUnavailable(Exception):
    """The room has no channel, or the hub could not be asked."""


class TeamContextDesk(Protocol):
    async def search(self, query: str) -> ContextSearchPage: ...
    async def read(self, page: str) -> ContextEntry: ...


def heading(entry: ContextEntry) -> str:
    """How a page is named in a result: `## 🔑 Token refresh · page ctx_1 · channel`."""
    title = entry.title.strip() or "Untitled"
    icon = f"{entry.icon} " if entry.icon else ""
    scope = "organization" if entry.channel_id is None else "channel"
    return f"## {icon}{title} · page {entry.id} · {scope}"


class SearchArgs(ToolArgs):
    query: str = Field(
        min_length=1,
        max_length=400,
        description="Words as they would appear in the page: 'token refresh', 'deploy'",
    )


class ReadArgs(ToolArgs):
    page: str = Field(
        min_length=3, max_length=64, pattern=r"^ctx_[A-Za-z0-9]+$", description="A page id: ctx_…"
    )


class ContextSearchTool(TypedTool[SearchArgs]):
    spec = ToolSpec(
        name=SEARCH_TOOL,
        description=(
            "Search the pages the organization and this room's channel wrote for their agents: "
            "what the team builds, its rules, its decisions. Returns the best pages with the lines "
            "that matched; read a whole page with context_read."
        ),
        risk=ToolRisk.READ,
        args_model=SearchArgs,
        guidelines=(
            "Before you guess at how this team does something (its conventions, decisions, names, "
            "where things run), search its context with `context_search`. Say which page you "
            "relied on.",
        ),
    )

    def __init__(self, desk: TeamContextDesk) -> None:
        self._desk = desk

    def subject(self, args: SearchArgs) -> str:
        return args.query

    async def run(self, args: SearchArgs, ctx: ToolCtx) -> ToolResult:
        try:
            found = await self._desk.search(args.query)
        except TeamContextUnavailable as error:
            raise ToolError(str(error)) from None
        if not found.items:
            return ToolResult(f"No page of the team's context matches {args.query!r}.")
        parts = [f"{heading(hit.entry)}\n{hit.snippet.strip()}" for hit in found.items]
        return ToolResult("\n\n".join(parts))


class ContextReadTool(TypedTool[ReadArgs]):
    spec = ToolSpec(
        name=READ_TOOL,
        description="Read one page of the team's context in whole, by the id context_search gave.",
        risk=ToolRisk.READ,
        args_model=ReadArgs,
    )

    def __init__(self, desk: TeamContextDesk) -> None:
        self._desk = desk

    def subject(self, args: ReadArgs) -> str:
        return args.page

    async def run(self, args: ReadArgs, ctx: ToolCtx) -> ToolResult:
        try:
            entry = await self._desk.read(args.page)
        except TeamContextUnavailable as error:
            raise ToolError(str(error)) from None
        body = entry.body.strip() or "(the page is empty)"
        if len(body) > READ_CHARS:
            body = body[:READ_CHARS] + "\n[the page was cut here]"
        state = "" if entry.status == "active" else f"\n(This page is {entry.status}.)"
        return ToolResult(f"{heading(entry)}{state}\n\n{body}")
