"""What is still open in a session, in words for its agent: what a summary must not lose."""

from collections.abc import Sequence
from typing import Final

from plural.protocol.models import SessionState, StepState, StepView

MARKS: Final = {StepState.TODO: " ", StepState.DOING: ">", StepState.DONE: "x"}


def steps_left(steps: Sequence[StepView]) -> str:
    """The whole list while a step of it is left, else nothing."""
    if all(step.state is StepState.DONE for step in steps):
        return ""
    lines = "\n".join(f"- [{MARKS[step.state]}] {step.text}" for step in steps)
    return f"Your steps:\n{lines}"


def still_open(state: SessionState) -> str:
    parts: list[str] = []
    if steps := steps_left(state.steps):
        parts.append(steps)
    if state.background:
        lines = "\n".join(f"- {item.id}: {item.command}" for item in state.background)
        parts.append(f"Still running in the background; do not start them again:\n{lines}")
    return "\n\n".join(parts)
