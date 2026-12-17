"""Telling when a run goes round in a circle.

A model that is stuck makes the same call and gets the same answer, or goes back and forth
between two or three calls that each answer as before. The result counts as well as the call:
asking again how a background command is doing is the same call with a new answer each time,
and that is waiting, not a circle. A command that prints nothing answers the same each time, so
such a result says itself that it is `waiting` and is left out.
"""

from collections import deque
from hashlib import sha256
from typing import Final, Literal

from plural.agent.context.meter import signature
from plural.agent.providers.base import ToolCallRequest
from plural.agent.tools.base import ToolResult

# The longest round that is looked for: A, B, C, A, B, C.
LONGEST_ROUND: Final = 3

CIRCLING: Final = (
    "You are going round in a circle: the same tool calls with the same arguments keep giving "
    "the same results, and making them again will not change that. Do something different "
    "now: read the result you already have, try another approach, or tell the user what "
    "stops you. The run ends if the circle goes on."
)

Verdict = Literal["fine", "warn", "stop"]


class Repeats:
    """The calls of one run and what each gave, watched for a round made `limit` times over."""

    def __init__(self, limit: int) -> None:
        self._limit = limit
        self._seen: deque[str] = deque(maxlen=limit * LONGEST_ROUND)
        self._warned = False

    def saw(self, call: ToolCallRequest, result: ToolResult) -> Verdict:
        """Take in one finished call. The first full circle is a warning for the model; a
        circle that goes on past the warning is where the run stops. A call that breaks the
        circle clears the warning."""
        if result.waiting:
            return "fine"
        gave = sha256(result.content.encode()).hexdigest()
        self._seen.append(f"{signature(call)}\n{result.is_error}\n{gave}")
        if not self._circling():
            self._warned = False
            return "fine"
        if self._warned:
            return "stop"
        self._warned = True
        return "warn"

    def _circling(self) -> bool:
        seen = list(self._seen)
        for round_ in range(1, LONGEST_ROUND + 1):
            span = round_ * self._limit
            if len(seen) < span:
                break
            tail = seen[-span:]
            if all(tail[index] == tail[index % round_] for index in range(span)):
                return True
        return False
