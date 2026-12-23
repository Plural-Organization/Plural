"""What the host tells the agent when something it left in the background has ended."""

from typing import Final

from plural.agent.prompts import tag
from plural.agent.tools.core.bash import Ended

# How the prompt that says so is marked: nobody typed it.
JOB: Final = "job"
# How often in a row the end of its own commands wakes the agent: one that starts the next command
# each time would otherwise go on for good. Anything else that starts a run counts anew.
JOBS_IN_A_ROW: Final = 10

LAST_JOB: Final = (
    "You have gone on like this many times with no word from them. The end of another command will "
    "not wake you: write to them now where things stand and what is left."
)


def job_text(ended: list[Ended], *, last: bool = False) -> str:
    """What the agent reads when commands it left in the background have ended. The `last` time
    in a row it is told to stop here and say where things stand."""
    parts = [
        tag(
            "ended",
            f"{'' if item.agent else '$ '}{item.command}\n"
            f"{item.output.strip() or '(it printed nothing more)'}",
            id=item.key,
            exit=str(item.exit_code),
        )
        for item in ended
    ]
    return "\n".join(
        (
            *parts,
            "What you left in the background has ended; nobody typed this. Go on with what it was "
            "for, and tell them how it went if they would want to know.",
            *((LAST_JOB,) if last else ()),
        )
    )


def job_title(ended: list[Ended]) -> str:
    return ", ".join(item.about or item.command.split("\n")[0] for item in ended)[:200]
