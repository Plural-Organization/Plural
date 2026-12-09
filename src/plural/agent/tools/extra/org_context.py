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
PROPOSE_TOOL: Final = "context_propose"
# A page read whole is cut here; the agent can say so and quote what it has.
READ_CHARS: Final = 20_000


class OrgContextUnavailable(Exception):
    """The room has no channel, or the hub could not be asked."""


class OrgContextDesk(Protocol):
    async def search(self, query: str) -> ContextSearchPage: ...
    async def read(self, page: str) -> ContextEntry: ...
    async def propose(
        self, title: str, body: str, icon: str | None, organization: bool
    ) -> ContextEntry: ...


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
            "what the organization builds, its rules, its decisions. Returns the best pages with "
            "the lines that matched; read a whole page with context_read."
        ),
        risk=ToolRisk.READ,
        args_model=SearchArgs,
        guidelines=(
            "Before you guess at how this organization does something (its conventions, "
            "decisions, names, where things run), search its context with `context_search`. Say "
            "which page you relied on.",
        ),
    )

    def __init__(self, desk: OrgContextDesk) -> None:
        self._desk = desk

    def subject(self, args: SearchArgs) -> str:
        return args.query

    async def run(self, args: SearchArgs, ctx: ToolCtx) -> ToolResult:
        try:
            found = await self._desk.search(args.query)
        except OrgContextUnavailable as error:
            raise ToolError(str(error)) from None
        if not found.items:
            return ToolResult(f"No page of the organization's context matches {args.query!r}.")
        parts = [f"{heading(hit.entry)}\n{hit.snippet.strip()}" for hit in found.items]
        return ToolResult("\n\n".join(parts))


class ContextReadTool(TypedTool[ReadArgs]):
    spec = ToolSpec(
        name=READ_TOOL,
        description=(
            "Read one page of the organization's context in whole, by the id context_search gave."
        ),
        risk=ToolRisk.READ,
        args_model=ReadArgs,
    )

    def __init__(self, desk: OrgContextDesk) -> None:
        self._desk = desk

    def subject(self, args: ReadArgs) -> str:
        return args.page

    async def run(self, args: ReadArgs, ctx: ToolCtx) -> ToolResult:
        try:
            entry = await self._desk.read(args.page)
        except OrgContextUnavailable as error:
            raise ToolError(str(error)) from None
        body = entry.body.strip() or "(the page is empty)"
        if len(body) > READ_CHARS:
            body = body[:READ_CHARS] + "\n[the page was cut here]"
        state = "" if entry.status == "active" else f"\n(This page is {entry.status}.)"
        return ToolResult(f"{heading(entry)}{state}\n\n{body}")


class ProposeArgs(ToolArgs):
    title: str = Field(min_length=1, max_length=120, description="A short name for the page")
    body: str = Field(
        min_length=1,
        max_length=20_000,
        description="The page in markdown: the decision or fact, why, and what it changes",
    )
    icon: str | None = Field(default=None, max_length=16, description="One emoji, optional")
    organization: bool = Field(
        default=False,
        description="True for the whole organization's context; the channel's by default",
    )


class ContextProposeTool(TypedTool[ProposeArgs]):
    # A suggestion changes nothing until a person takes it in, so it needs no approval.
    spec = ToolSpec(
        name=PROPOSE_TOOL,
        description=(
            "Suggest a new page for the organization's context: a decision the people here made, "
            "a fact or a rule worth keeping for the next agent. It waits in Proposed until a "
            "person takes it in or declines it, and records this room as where it came from. "
            "Where an admin lets your owner's agents write a channel's context, it goes in at once."
        ),
        risk=ToolRisk.READ,
        args_model=ProposeArgs,
        guidelines=(
            "When the people in the room settle a decision, a convention or a fact the next agent "
            "should know, and no page of the organization's context says it yet, suggest one with "
            "`context_propose`. Keep it short and say so in your answer; never suggest what you "
            "only guessed.",
        ),
    )

    def __init__(self, desk: OrgContextDesk) -> None:
        self._desk = desk

    def subject(self, args: ProposeArgs) -> str:
        return args.title

    async def run(self, args: ProposeArgs, ctx: ToolCtx) -> ToolResult:
        try:
            entry = await self._desk.propose(
                args.title.strip(), args.body.strip(), args.icon, args.organization
            )
        except OrgContextUnavailable as error:
            raise ToolError(str(error)) from None
        where = "organization's" if entry.channel_id is None else "channel's"
        if entry.status == "active":
            # An admin lets this agent's owner write the channel's context without review.
            return ToolResult(
                f"{heading(entry)}\nWritten to the {where} context: your owner's agents may write "
                "there without review, so every agent of the channel reads it from now on. Say so "
                "in your answer."
            )
        return ToolResult(
            f"{heading(entry)}\nSuggested for the {where} context. It waits in Proposed until a "
            "person takes it in."
        )
