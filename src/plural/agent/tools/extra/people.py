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


@dataclass(frozen=True, slots=True)
class Person:
    participant_id: str
    name: str
    host: bool = False


@dataclass(frozen=True, slots=True)
class Answered:
    """One answer per question, and whoever gave them: their name, and whether that is the host."""

    texts: tuple[str, ...]
    by: str
    host: bool


# What `to` says when the question is for the whole room, and when it is for the room's host.
EVERYONE: Final = "everyone"
HOST: Final = "host"


class Unanswered(Exception):
    """The question or task ended without an answer; the message says why, for the agent."""


class PeopleDesk(Protocol):
    def helpers(self) -> tuple[Helper, ...]: ...

    def people(self) -> tuple[Person, ...]: ...

    async def ask(
        self,
        items: tuple[QuestionItem, ...],
        asked_of: str,
        cancel: asyncio.Event,
        *,
        everyone: bool = False,
    ) -> Answered: ...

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
    to: str | None = Field(
        default=None,
        max_length=80,
        description=(
            "Who answers. Leave it out to ask the person whose request you are working on: that "
            "is right for almost every question. Give a person's name, as it appears in the "
            "room, when the decision is theirs and not the requester's (their code, their "
            f"service, their call). Give '{HOST}' when the consent needed is the host's: the "
            "session runs on their computer, so anything about their files, their data or "
            "what may be deleted there is theirs to decide, whoever asked for it. Give "
            f"'{EVERYONE}' only when anyone in the room can settle it; the first answer stands."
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
                "Ask a person in the room a question and wait for their answer: by default the "
                "person you are working for, or with `to` a named person or everyone. Use it "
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
        asked_of, everyone = self._addressee(args.to, ctx.provenance.initiator_id)
        try:
            answered = await self._desk.ask(
                args.questions, asked_of, ctx.cancel or asyncio.Event(), everyone=everyone
            )
        except Unanswered as reason:
            raise ToolError(str(reason)) from None
        lines = [
            f"{item.question}\n→ {answer}"
            for item, answer in zip(args.questions, answered.texts, strict=True)
        ]
        # Named, so the agent knows whose word it has: the host may answer for someone who left.
        # The role comes first and from the host's own state: a guest may go by the host's name.
        who = "The host" if answered.host else "A guest"
        return ToolResult(f"{who}, {answered.by}, answered:\n\n" + "\n\n".join(lines))

    def _addressee(self, to: str | None, requester: str) -> tuple[str, bool]:
        """Whose question it is, and whether the whole room may answer it."""
        wanted = " ".join((to or "").split())
        if not wanted:
            return requester, False
        if wanted.casefold() == EVERYONE:
            return requester, True
        people = self._desk.people()
        if wanted.casefold() == HOST:
            host = next((person for person in people if person.host), None)
            if host is None:
                raise ToolError("the host is not connected now; wait, or do not do it")
            return host.participant_id, False
        found = [person for person in people if person.name.casefold() == wanted.casefold()]
        if len(found) == 1:
            return found[0].participant_id, False
        here = ", ".join(person.name for person in people) or "nobody else"
        if found:
            raise ToolError(f"more than one person here is called {wanted}; in the room: {here}")
        raise ToolError(
            f"{wanted} is not in the room now; in the room: {here}. Leave `to` out to ask the "
            "person you are working for. A colleague who is not here gets the question in their "
            "inbox with `ask_colleague`: find it with `tool_search`"
        )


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
            # The kind is in the subject, so "Always" for a question never lets a task through.
            subject=f"{helper.name} ({args.kind}): {' '.join(args.task.split())[:120]}",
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
