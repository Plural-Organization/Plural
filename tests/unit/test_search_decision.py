"""The benchmark of whether the agent decides to search: its cases and its scoring, with a model
that answers by a rule."""

import asyncio
from collections.abc import AsyncIterator

from benchmarks.search_decision import CASES, Case, Move, check, measure, request_parts

from plural.agent.providers.base import (
    LlmEvent,
    LlmRequest,
    Stop,
    ToolCallReady,
    ToolCallRequest,
)


class ByRule:
    """Searches when the question names Slack, reaches for Jira's own tool on a ticket key."""

    async def stream(
        self, request: LlmRequest, *, cancel: asyncio.Event
    ) -> AsyncIterator[LlmEvent]:
        asked = request.messages[-1].content
        if "Slack" in asked:
            yield ToolCallReady(call=ToolCallRequest(id="1", name="context_search"))
        elif "PLAT-" in asked:
            yield ToolCallReady(call=ToolCallRequest(id="1", name="jira__get_issue"))
        yield Stop(reason="end_turn")


def test_the_cases_and_the_three_prompts_hold_together() -> None:
    check()
    assert sum(case.want == "search" for case in CASES) >= 15
    assert sum(case.want == "no_search" for case in CASES) >= 8


def test_only_the_services_variant_names_the_services() -> None:
    assert "Slack, Jira, GitHub, Confluence" in request_parts("services")[0]
    assert "Slack" not in request_parts("rule")[0]
    assert "one call covers" in request_parts("rule")[0]
    assert "one call covers" not in request_parts("pages")[0]


def test_a_run_is_scored_by_the_first_move() -> None:
    cases = (
        Case("What did we decide in Slack?", "search", "slack"),
        Case("What is the status of PLAT-1?", "search", "jira"),
        Case("How do we deploy?", "search", "pages"),
        Case("What is 2 + 2?", "no_search", "general"),
    )

    score = asyncio.run(measure(ByRule(), "services", cases, jobs=2))

    assert score.searched_when_due == 1 / 3
    # The Slack question was searched and the ticket was asked of Jira: two of three looked.
    assert score.looked_when_due == 2 / 3
    assert score.quiet_when_not == 1.0
    # Reaching for the service's own tool is counted apart from saying nothing.
    assert score.went_around == 1
    assert score.by_about() == {"slack": (1, 1), "jira": (0, 1), "pages": (0, 1), "general": (1, 1)}
    assert Move(cases[3], ("context_search",)).right is False
