"""Tools that reach the people in the room.

`ask_user` stops the run to ask the person whose prompt it is a question with answers to pick
from, the way Claude Code's AskUserQuestion does. `teammate` hands a task to an agent a
participant lends: it runs on their computer, with their model, and its report comes back here.
Both wait on the session, which owns the questions and tasks, through a PeopleDesk.
"""

import asyncio
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Final, Protocol

from pydantic import Field, JsonValue

from plural.agent.providers.base import ToolSchema
from plural.agent.tools.base import (
    PreparedCall,
    ToolArgs,
    ToolCtx,
    ToolError,
    ToolResult,
    args_schema,
)
from plural.agent.tools.truncation import truncate_head
from plural.protocol.models import (
    QUESTION_ITEMS,
    QUESTION_LABEL,
    QUESTION_OPTIONS,
    DelegationKind,
    QuestionItem,
    ToolRisk,
)

ASK_TOOL: Final = "ask_user"
TEAMMATE_TOOL: Final = "teammate"
MAX_TASK: Final = 8000


@dataclass(frozen=True, slots=True)
class Helper:
    participant_id: str
    name: str
    agent: str


class Unanswered(Exception):
    """The question or task ended without an answer; the message says why, for the agent."""


class PeopleDesk(Protocol):
    def helpers(self) -> tuple[Helper, ...]: ...

    async def ask(
        self, items: tuple[QuestionItem, ...], asked_of: str, cancel: asyncio.Event
    ) -> tuple[str, ...]: ...

    async def delegate(
        self,
        helper: Helper,
        task: str,
        emit: Callable[[str], None],
        cancel: asyncio.Event,
        kind: DelegationKind = DelegationKind.TASK,
    ) -> str: ...


class AskArgs(ToolArgs):
    questions: tuple[QuestionItem, ...] = Field(
        min_length=1,
        max_length=QUESTION_ITEMS,
        description=(
            f"One to {QUESTION_ITEMS} questions. Each has a question, a header of a word or two, "
            f"two to {QUESTION_OPTIONS} options (a label of a few words, at most "
            f"{QUESTION_LABEL} characters, and a description of at most 300 for the details), and "
            "multi_select when several options can be true. The person can always type their "
            "own answer instead, so do not add an 'Other' option."
        ),
    )


class AskUserTool:
    """Asks the person the run belongs to, and waits for what they pick."""

    def __init__(self, desk: PeopleDesk) -> None:
        self._desk = desk

    @property
    def name(self) -> str:
        return ASK_TOOL

    def schema(self) -> ToolSchema:
        return ToolSchema(
            name=ASK_TOOL,
            description=(
                "Ask the person you are working for a question and wait for their answer. Use it "
                "when a decision is theirs to make and you cannot find it out yourself: which "
                "approach to take, what they meant, which of several real options they prefer. "
                "Do not use it for things you can learn by reading code or running a command, or "
                "to ask permission for a tool call (the host approves those). Offer concrete "
                "options; put the one you recommend first and end its label with (Recommended)."
            ),
            parameters=args_schema(AskArgs),
        )

    def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall:
        args = AskArgs.model_validate(raw)
        subject = " · ".join(item.header or item.question[:40] for item in args.questions)
        return PreparedCall(
            name=ASK_TOOL,
            risk=ToolRisk.READ,
            subject=subject[:120],
            execute=lambda ctx: self._run(args, ctx),
        )

    async def _run(self, args: AskArgs, ctx: ToolCtx) -> ToolResult:
        if ctx.provenance is None:
            raise ToolError("there is no one to ask in this run")
        try:
            answers = await self._desk.ask(
                args.questions, ctx.provenance.initiator_id, ctx.cancel or asyncio.Event()
            )
        except Unanswered as reason:
            raise ToolError(str(reason)) from None
        lines = [
            f"{item.question}\n→ {answer}"
            for item, answer in zip(args.questions, answers, strict=True)
        ]
        return ToolResult("The person answered:\n\n" + "\n\n".join(lines))


class TeammateArgs(ToolArgs):
    person: str = Field(description="Name of the teammate whose agent takes the task.")
    task: str = Field(
        min_length=1,
        max_length=MAX_TASK,
        description="The complete task or question, with everything their agent needs to know.",
    )
    kind: DelegationKind = Field(
        default=DelegationKind.TASK,
        description=(
            "question: their agent only reads (their code, their notes) and answers; it changes "
            "nothing, and they may let questions through without being asked each time. "
            "task: their agent may edit and run things on their computer, under their approvals."
        ),
    )


class TeammateTool:
    """Hands a task to the agent a participant lends, and returns its report."""

    def __init__(self, desk: PeopleDesk) -> None:
        self._desk = desk

    @property
    def name(self) -> str:
        return TEAMMATE_TOOL

    def schema(self) -> ToolSchema:
        helpers = self._desk.helpers()
        parameters = args_schema(TeammateArgs)
        if helpers:
            parameters["properties"]["person"]["enum"] = [helper.name for helper in helpers]
        lent = ", ".join(f"{helper.name} ({helper.agent})" for helper in helpers) or "nobody yet"
        return ToolSchema(
            name=TEAMMATE_TOOL,
            description=(
                "Ask the agent a teammate in this room lends, or hand it a task. It runs on their "
                "computer, in their own project folder, with their model and their tools, and "
                "returns a report; they see what you sent and can turn it down. Prefer kind "
                "question when you only need to know something about their code or their part "
                "of the system: it is quicker and changes nothing there. Use kind task to split "
                "independent work, or for work that needs their machine. Give a complete, "
                "self-contained text: their agent does not see this conversation or your files. "
                f"Lent now: {lent}."
            ),
            parameters=parameters,
        )

    def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall:
        args = TeammateArgs.model_validate(raw)
        helpers = self._desk.helpers()
        helper = next((item for item in helpers if item.name == args.person), None)
        if helper is None:
            lent = ", ".join(item.name for item in helpers) or "nobody lends an agent now"
            raise ToolError(f"{args.person} does not lend an agent; lent: {lent}")
        return PreparedCall(
            name=TEAMMATE_TOOL,
            # The task leaves this computer for someone else's, so the host decides.
            risk=ToolRisk.EXEC,
            subject=f"{helper.name}: {' '.join(args.task.split())[:120]}",
            execute=lambda ctx: self._run(helper, args, ctx),
        )

    async def _run(self, helper: Helper, args: TeammateArgs, ctx: ToolCtx) -> ToolResult:
        ctx.emit(f"{helper.name}'s {helper.agent}\n")
        try:
            report = await self._desk.delegate(
                helper, args.task, ctx.emit, ctx.cancel or asyncio.Event(), args.kind
            )
        except Unanswered as reason:
            raise ToolError(str(reason)) from None
        return ToolResult(truncate_head(report) + f"\n\n[{helper.name} · {helper.agent}]")
