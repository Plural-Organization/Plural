"""What is still open in a session, in words for its agent: what a summary must not lose."""

from typing import Final

from plural.protocol.models import SessionState, StepState

MARKS: Final = {StepState.TODO: " ", StepState.DOING: ">", StepState.DONE: "x"}


def still_open(state: SessionState) -> str:
    parts: list[str] = []
    if any(step.state is not StepState.DONE for step in state.steps):
        lines = "\n".join(f"- [{MARKS[step.state]}] {step.text}" for step in state.steps)
        parts.append(f"Your steps:\n{lines}")
    if state.background:
        lines = "\n".join(f"- {item.id}: {item.command}" for item in state.background)
        parts.append(f"Still running in the background; do not start them again:\n{lines}")
    return "\n\n".join(parts)
