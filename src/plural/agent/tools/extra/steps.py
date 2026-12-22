"""`steps`: the agent's list of what it is going to do, ticked off for all to see (ADR 0049)."""

from collections.abc import Callable
from typing import Final

from pydantic import Field

from plural.agent.tools.base import ToolArgs, ToolCtx, ToolResult, ToolSpec, TypedTool
from plural.protocol.models import MAX_STEPS, StepState, StepView, ToolRisk

STEPS: Final = "steps"

Show = Callable[[tuple[StepView, ...]], None]


class StepsArgs(ToolArgs):
    steps: tuple[StepView, ...] = Field(
        max_length=MAX_STEPS, description="The whole list, in order; it replaces the one before."
    )


class StepsTool(TypedTool[StepsArgs]):
    spec = ToolSpec(
        name=STEPS,
        description=(
            "Show the people in the room what you are going to do and how far you are. Send the "
            "whole list each time: once when you start, and again as soon as a step is done."
        ),
        # A list of its own; it changes nothing of theirs.
        risk=ToolRisk.READ,
        args_model=StepsArgs,
        guidelines=(
            "For work of three or more steps, or several requests at once, keep the list with "
            "steps: one step doing at a time, done only when you checked that it works. Not for "
            "a question or a small change.",
        ),
    )

    def __init__(self, show: Show) -> None:
        self._show = show

    def subject(self, args: StepsArgs) -> str:
        done = sum(step.state is StepState.DONE for step in args.steps)
        return f"{done}/{len(args.steps)}"

    async def run(self, args: StepsArgs, ctx: ToolCtx) -> ToolResult:
        self._show(args.steps)
        left = [step.text for step in args.steps if step.state is not StepState.DONE]
        if not left:
            return ToolResult("Shown: every step is done.")
        return ToolResult(f"Shown. {len(left)} left, next: {left[0]}")
