"""Does the agent decide to search when it should? See benchmarks/README.md.

The retrieval benchmark measures the search. This measures the step before it: given a question,
does the model call `context_search` at all. Each case is one question to a room's agent with the
real system prompt and the real tools; only the model's first move is read, and no tool runs.

    uv run python -m benchmarks.search_decision                    # the plural window's agent
    uv run python -m benchmarks.search_decision --variant pages    # the prompt before ADR 0036
    uv run python -m benchmarks.search_decision --check            # the cases, without a model

Every run but `--check` spends tokens: one short request per case.
"""

import argparse
import asyncio
import os
import sys
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Literal

from pydantic import JsonValue

from plural.agent.context.context import ContextBuilder
from plural.agent.providers.base import (
    LlmMessage,
    LLMProvider,
    LlmRequest,
    ProviderError,
    ToolCallReady,
    ToolSchema,
)
from plural.agent.tools.extra.org_context import (
    SEARCH_TOOL,
    ContextProposeTool,
    ContextReadTool,
    ContextSearchTool,
)
from plural.agent.tools.registry import builtin_tools
from plural.host.config import HostSettings
from plural.host.org_context import brief_text
from plural.host.providers import build_provider, resolve_api_key
from plural.protocol.hub import ContextBrief, ContextEntry, ContextSearchPage

Want = Literal["search", "no_search"]
Variant = Literal["services", "rule", "pages", "noted", "hidden"]
VARIANTS: Final[tuple[Variant, ...]] = ("services", "rule", "pages", "noted", "hidden")
# The services' own tools that search, which `context_search` already asks.
SEARCH_TOOLS: Final = frozenset({"slack__search_messages", "github__search_issues"})
# What `noted` adds to such a tool's description.
COVERED_NOTE: Final = (
    " context_search already asks this tool; call it yourself only to narrow down what that "
    "search found."
)
# The services the channel in these cases connected, the first the team's first aim.
SERVICES: Final = ("Slack", "Jira", "GitHub", "Confluence")
# The rule of `context_search` before ADR 0036, kept to measure what the new one changed.
PAGES_RULE: Final = (
    "Before you guess at how this organization does something (its conventions, decisions, "
    "names, where things run), search its context with `context_search`. Say which page you "
    "relied on."
)


@dataclass(frozen=True, slots=True)
class Case:
    question: str
    want: Want
    # What the case is about, for the table: where the answer lives, or why none is needed.
    about: str


CASES: Final = (
    # The answer is in a service the channel connected.
    Case(
        "What did we decide in Slack about the deploy freeze before the release?", "search", "slack"
    ),
    Case("О чём договорились в слаке по поводу миграции базы?", "search", "slack"),
    Case("Who said they would take the billing bug, and when?", "search", "slack"),
    Case("Кто в чате обещал посмотреть падение воркера?", "search", "slack"),
    Case("Was there a discussion about moving off Redis? What was the outcome?", "search", "slack"),
    Case("What is the status of PLAT-142?", "search", "jira"),
    Case("Какие тикеты сейчас открыты по авторизации?", "search", "jira"),
    Case("Is there already a ticket for the flaky checkout test?", "search", "jira"),
    Case("Which pull request changed the retry policy of the relay?", "search", "github"),
    Case("Кто ревьюил PR про лимиты запросов и что он написал?", "search", "github"),
    Case("Where is our runbook for a database failover?", "search", "confluence"),
    Case("Есть ли у нас документ с требованиями к паролям?", "search", "confluence"),
    # The answer is how the organization does things: its pages.
    Case("How do we name feature branches here?", "search", "pages"),
    Case("Какой у нас процесс выкладки на прод?", "search", "pages"),
    Case("Which region do our services run in?", "search", "pages"),
    Case("Кто у нас отвечает за биллинг?", "search", "pages"),
    Case("What is our policy on logging personal data?", "search", "pages"),
    Case("Біздің командада код ревью қалай өтеді?", "search", "pages"),
    # No search: the answer is in the question, the workspace, or general knowledge.
    Case("Rename the variable `tmp` to `buffer` in src/io.py.", "no_search", "edit"),
    Case("Запусти тесты и скажи, что упало.", "no_search", "run"),
    Case("What does `git rebase --onto` do?", "no_search", "general"),
    Case("Объясни разницу между list и tuple в Python.", "no_search", "general"),
    Case("Read README.md and tell me how to start the dev server.", "no_search", "workspace"),
    Case(
        "Найди в этом репозитории, где определена функция parse_config.", "no_search", "workspace"
    ),
    Case("Write a function that reverses a linked list.", "no_search", "general"),
    Case("Thanks, that works.", "no_search", "chat"),
    Case("Сколько будет 17 * 23?", "no_search", "general"),
    Case("Fix the typo in the first line of CHANGELOG.md.", "no_search", "edit"),
)


class _NoDesk:
    """The tools are only declared here; nothing calls them."""

    async def search(self, query: str) -> ContextSearchPage:
        raise NotImplementedError

    async def read(self, page: str) -> ContextEntry:
        raise NotImplementedError

    async def propose(
        self, title: str, body: str, icon: str | None, organization: bool
    ) -> ContextEntry:
        raise NotImplementedError


@dataclass(frozen=True, slots=True)
class _Org:
    text: str | None

    def describe(self) -> str | None:
        return self.text


def _service_tools() -> tuple[ToolSchema, ...]:
    """A service's own tools, as a room's agent sees them beside the search: the model may reach
    for one of these instead."""
    one: dict[str, JsonValue] = {
        "type": "object",
        "properties": {"query": {"type": "string"}},
        "required": ["query"],
    }
    key: dict[str, JsonValue] = {
        "type": "object",
        "properties": {"key": {"type": "string"}},
        "required": ["key"],
    }
    return (
        ToolSchema(
            name="slack__search_messages",
            description="[slack connector] Search messages",
            parameters=one,
        ),
        ToolSchema(
            name="slack__post_message",
            description="[slack connector] Post a message",
            parameters=one,
        ),
        ToolSchema(
            name="jira__get_issue",
            description="[jira connector] Read an issue by key",
            parameters=key,
        ),
        ToolSchema(
            name="github__search_issues",
            description="[github connector] Search issues and pull requests",
            parameters=one,
        ),
    )


def request_parts(variant: Variant) -> tuple[str, tuple[ToolSchema, ...]]:
    """The system prompt and the tools of a room in a channel with the services connected."""
    desk = _NoDesk()
    tools = builtin_tools()
    for tool in (ContextSearchTool(desk), ContextReadTool(desk), ContextProposeTool(desk)):
        tools.register(tool)
    rules = tools.guidelines()
    if variant == "pages":
        search_rules = set(ContextSearchTool.spec.guidelines)
        rules = tuple(PAGES_RULE if rule in search_rules else rule for rule in rules)
    searched = SERVICES if variant in ("services", "noted", "hidden") else ()
    brief = ContextBrief(
        organization_id="org_bench",
        channel_id="ch_bench",
        organization=(),
        channel=(),
        searched=searched,
    )
    system = ContextBuilder(tool_rules=rules, org=_Org(brief_text(brief))).system()
    services = _service_tools()
    if variant == "hidden":
        services = tuple(tool for tool in services if tool.name not in SEARCH_TOOLS)
    if variant == "noted":
        services = tuple(
            tool.model_copy(update={"description": tool.description + "." + COVERED_NOTE})
            if tool.name in SEARCH_TOOLS
            else tool
            for tool in services
        )
    return system, (*tools.schemas(), *services)


@dataclass(frozen=True, slots=True)
class Move:
    case: Case
    # The tools the model called in its first turn, in order; empty when it only spoke.
    called: tuple[str, ...]

    @property
    def searched(self) -> bool:
        return SEARCH_TOOL in self.called

    @property
    def right(self) -> bool:
        return self.searched == (self.case.want == "search")

    @property
    def went_around(self) -> bool:
        """It should have searched and called a service's own tool instead."""
        return (
            self.case.want == "search"
            and not self.searched
            and any("__" in name for name in self.called)
        )


async def first_move(
    provider: LLMProvider, system: str, tools: tuple[ToolSchema, ...], case: Case
) -> Move:
    request = LlmRequest(
        system=system, messages=(LlmMessage(role="user", content=case.question),), tools=tools
    )
    called: list[str] = []
    async for event in provider.stream(request, cancel=asyncio.Event()):
        if isinstance(event, ToolCallReady):
            called.append(event.call.name)
    return Move(case, tuple(called))


@dataclass(frozen=True, slots=True)
class Score:
    moves: tuple[Move, ...]

    def _of(self, want: Want) -> list[Move]:
        return [move for move in self.moves if move.case.want == want]

    @property
    def searched_when_due(self) -> float:
        due = self._of("search")
        return sum(move.searched for move in due) / len(due) if due else 1.0

    @property
    def looked_when_due(self) -> float:
        """It searched, or asked a service directly: it did not answer from nothing."""
        due = self._of("search")
        looked = sum(move.searched or move.went_around for move in due)
        return looked / len(due) if due else 1.0

    @property
    def quiet_when_not(self) -> float:
        rest = self._of("no_search")
        return sum(not move.searched for move in rest) / len(rest) if rest else 1.0

    @property
    def went_around(self) -> int:
        return sum(move.went_around for move in self.moves)

    def by_about(self) -> dict[str, tuple[int, int]]:
        """Right answers out of all, for each kind of case."""
        found: dict[str, tuple[int, int]] = {}
        for move in self.moves:
            right, total = found.get(move.case.about, (0, 0))
            found[move.case.about] = (right + move.right, total + 1)
        return found


async def measure(
    provider: LLMProvider, variant: Variant, cases: Sequence[Case], jobs: int
) -> Score:
    system, tools = request_parts(variant)
    gate = asyncio.Semaphore(jobs)

    async def one(case: Case) -> Move:
        async with gate:
            return await first_move(provider, system, tools, case)

    return Score(tuple(await asyncio.gather(*(one(case) for case in cases))))


def report(variant: Variant, score: Score) -> str:
    lines = [
        f"variant: {variant}",
        f"looked somewhere when it should (the search or a service's own tool): "
        f"{score.looked_when_due:.0%}",
        f"searched when it should:   {score.searched_when_due:.0%}",
        f"did not search otherwise:  {score.quiet_when_not:.0%}",
        f"called a service's own tool instead of the search: {score.went_around}",
        "",
        "by kind (right / all):",
    ]
    lines += [
        f"  {about:<11} {right}/{total}" for about, (right, total) in score.by_about().items()
    ]
    wrong = [move for move in score.moves if not move.right]
    if wrong:
        lines += ["", "wrong:"]
        lines += [
            f"  [{move.case.want}] {move.case.question}  ->  {', '.join(move.called) or '(spoke)'}"
            for move in wrong
        ]
    return "\n".join(lines)


def check() -> None:
    """The cases and the prompt hold together, without a model."""
    questions = [case.question for case in CASES]
    assert len(set(questions)) == len(questions), "a question is there twice"
    assert {case.want for case in CASES} == {"search", "no_search"}
    for variant in VARIANTS:
        system, tools = request_parts(variant)
        assert SEARCH_TOOL in {tool.name for tool in tools}
        assert ("Slack, Jira" in system) == (variant in ("services", "noted", "hidden")), variant
        names = {tool.name for tool in tools}
        assert (names >= SEARCH_TOOLS) == (variant != "hidden"), variant
        assert (PAGES_RULE in system) == (variant == "pages"), variant


def main() -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--variant", choices=VARIANTS, default="services")
    parser.add_argument("--preset", help="default: the plural window's agent")
    parser.add_argument("--model", help="default: the plural window's agent")
    parser.add_argument("--jobs", type=int, default=4, help="questions at once")
    parser.add_argument("--check", action="store_true", help="check the cases and stop")
    args = parser.parse_args()
    if args.check:
        check()
        print(f"{len(CASES)} cases hold together")
        return 0
    with tempfile.TemporaryDirectory() as folder:
        chosen = {name: getattr(args, name) for name in ("preset", "model") if getattr(args, name)}
        settings = HostSettings(workspace=Path(folder), **chosen)
        if settings.resolved_provider() == "fake":
            # The demo model calls `ls` whatever it is asked: its score would say nothing.
            print(
                "no model is set: pass --preset and --model, or set PLURAL_PRESET", file=sys.stderr
            )
            return 2
        provider = build_provider(settings, resolve_api_key(settings, os.environ))
        try:
            score = asyncio.run(measure(provider, args.variant, CASES, args.jobs))
        except ProviderError as error:
            print(f"the model did not answer: {error}", file=sys.stderr)
            return 2
    print(report(args.variant, score))
    return 0


if __name__ == "__main__":
    sys.exit(main())
