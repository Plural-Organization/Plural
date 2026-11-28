"""The agent's PeopleDesk: questions and tasks go to the session as inbox messages, and the tool
waits for the session to say how they ended, so the room sees them in one place."""

import asyncio
from collections.abc import Callable
from typing import Final

from plural.agent.tools.extra.people import Helper, Unanswered
from plural.host.inbox import (
    DelegationNeeded,
    DelegationResult,
    Inbox,
    PeopleDropped,
    QuestionNeeded,
)
from plural.protocol.models import DelegationOutcome, QuestionItem, SessionState

# People step away; after this the agent goes on without them.
QUESTION_WAIT_S: Final = 30 * 60
TASK_WAIT_S: Final = 30 * 60


class InboxPeople:
    def __init__(
        self,
        inbox: Inbox,
        *,
        question_wait_s: float = QUESTION_WAIT_S,
        task_wait_s: float = TASK_WAIT_S,
    ) -> None:
        self._inbox = inbox
        self._state: Callable[[], SessionState] = SessionState
        self._question_wait_s = question_wait_s
        self._task_wait_s = task_wait_s

    def attach(self, state: Callable[[], SessionState]) -> None:
        self._state = state

    def helpers(self) -> tuple[Helper, ...]:
        state = self._state()
        found: list[Helper] = []
        for helper in state.helpers.values():
            person = state.participants.get(helper.participant_id)
            if person is not None and person.connected:
                found.append(Helper(helper.participant_id, person.name, helper.agent))
        return tuple(found)

    async def ask(
        self, items: tuple[QuestionItem, ...], asked_of: str, cancel: asyncio.Event
    ) -> tuple[str, ...]:
        reply: asyncio.Future[tuple[str, ...] | None] = asyncio.get_running_loop().create_future()
        self._inbox.put(QuestionNeeded(items=items, asked_of=asked_of, reply=reply))
        answers = await self._wait(
            reply, cancel, self._question_wait_s, "nobody answered in 30 minutes"
        )
        if answers is None:
            raise Unanswered(
                "the person skipped the question; go on with your best judgment "
                "and say what you assumed"
            )
        return answers

    async def delegate(
        self, helper: Helper, task: str, emit: Callable[[str], None], cancel: asyncio.Event
    ) -> str:
        reply: asyncio.Future[DelegationResult] = asyncio.get_running_loop().create_future()
        self._inbox.put(
            DelegationNeeded(
                participant_id=helper.participant_id, task=task, emit=emit, reply=reply
            )
        )
        result = await self._wait(
            reply, cancel, self._task_wait_s, f"{helper.name}'s agent did not finish in 30 minutes"
        )
        match result.outcome:
            case DelegationOutcome.DONE if result.report:
                return result.report
            case DelegationOutcome.DECLINED:
                raise Unanswered(
                    f"{helper.name} turned the task down; do it yourself or ask someone else"
                )
            case _:
                raise Unanswered(
                    f"{helper.name}'s agent did not finish: {result.error or result.outcome}"
                )

    async def _wait[T](
        self, reply: asyncio.Future[T], cancel: asyncio.Event, timeout: float, late: str
    ) -> T:
        stopped = asyncio.ensure_future(cancel.wait())
        try:
            done, _ = await asyncio.wait(
                {reply, stopped}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
            )
        finally:
            stopped.cancel()
        if reply in done:
            return reply.result()
        reason = "the run was stopped" if cancel.is_set() else late
        self._inbox.put(PeopleDropped(reply=reply, reason=reason))  # type: ignore[arg-type]
        raise Unanswered(reason)
