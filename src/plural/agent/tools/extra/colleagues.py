"""`ask_colleague`: the agent puts a question, a task or a note in a colleague's inbox (ADR 0026).

It does not run anything on the colleague's side: the item waits on the hub until the person chooses
what to do with it, and their approvals apply to whatever their agent then does. The host sees the
exact text and the addressee before anything leaves this computer.
"""

from collections.abc import Mapping
from typing import Final, Literal, Protocol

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
from plural.protocol.models import ToolRisk

ASK_COLLEAGUE_TOOL: Final = "ask_colleague"
MAX_TEXT: Final = 8000
Kind = Literal["ask", "task", "review", "message", "handoff"]


class NotSent(Exception):
    """The item did not go; the message says why, for the agent."""


class ColleaguesDesk(Protocol):
    async def send(self, person: str, kind: Kind, text: str, room: str | None) -> str:
        """Sends it and returns the name of the person it went to. Raises `NotSent`."""
        ...


class AskColleagueArgs(ToolArgs):
    person: str = Field(min_length=1, max_length=80, description="The colleague's name.")
    kind: Kind = Field(
        default="ask",
        description=(
            "ask: a question that needs an answer. task: work to do. review: something to "
            "check. message: a note that asks nothing. handoff: ask them to hand over their "
            "work in progress (the branch, what is done and what is left) so you can go on."
        ),
    )
    text: str = Field(
        min_length=1,
        max_length=MAX_TEXT,
        description="Self-contained: they do not see this conversation.",
    )


class AskColleagueTool:
    def __init__(self, desk: ColleaguesDesk, room: str | None = None) -> None:
        self._desk = desk
        self._room = room

    @property
    def name(self) -> str:
        return ASK_COLLEAGUE_TOOL

    def schema(self) -> ToolSchema:
        return ToolSchema(
            name=ASK_COLLEAGUE_TOOL,
            description=(
                "Put a question, a task, a review request, a handoff request or a note in a "
                "colleague's inbox. They decide when and how to handle it; nothing runs on their "
                "side until they say so, and you get no answer back in this run: send it and go "
                "on, their answer reaches the person's inbox. Use it when their session is not "
                "running or the answer is not needed now. The host approves each send."
            ),
            parameters=args_schema(AskColleagueArgs),
        )

    def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall:
        args = AskColleagueArgs.model_validate(raw)
        return PreparedCall(
            name=ASK_COLLEAGUE_TOOL,
            # The text leaves this computer for the hub and someone else, so the host decides.
            risk=ToolRisk.EXEC,
            subject=f"{args.person} ({args.kind}): {' '.join(args.text.split())[:120]}",
            execute=lambda ctx: self._send(args, ctx),
        )

    async def _send(self, args: AskColleagueArgs, ctx: ToolCtx) -> ToolResult:
        try:
            sent_to = await self._desk.send(args.person, args.kind, args.text, self._room)
        except NotSent as reason:
            raise ToolError(str(reason)) from None
        return ToolResult(
            f"Sent to {sent_to}'s inbox. They will see it when they next look; "
            "there is no answer to wait for in this run."
        )
