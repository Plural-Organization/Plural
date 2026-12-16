"""The agent's PeopleDesk: questions and tasks go to the session as inbox messages, and the tool
waits for the session to say how they ended, so the room sees them in one place."""

import asyncio
from collections.abc import AsyncIterator, Callable
from typing import Final

from plural.agent.loop.events import AgentEvent, RunEnd, ToolEnd, ToolOutput, ToolStart
from plural.agent.tools.base import ToolResult
from plural.agent.tools.extra.people import (
    TEAMMATE_TOOL,
    Answered,
    Helper,
    Person,
    Unanswered,
)
from plural.host.inbox import (
    Answers,
    DelegationNeeded,
    DelegationResult,
    Inbox,
    PeopleDropped,
    QuestionNeeded,
)
from plural.protocol.models import (
    DelegationKind,
    DelegationOutcome,
    QuestionItem,
    Role,
    RunEndReason,
    SessionState,
    ToolCallView,
    ToolRisk,
    Usage,
)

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

    def people(self) -> tuple[Person, ...]:
        """Who the agent may ask now: everyone connected who is not only watching."""
        return tuple(
            Person(person.id, person.name, host=person.role is Role.HOST)
            for person in self._state().participants.values()
            if person.connected and person.role is not Role.VIEWER
        )

    async def ask(
        self,
        items: tuple[QuestionItem, ...],
        asked_of: str,
        cancel: asyncio.Event,
        *,
        everyone: bool = False,
    ) -> Answered:
        reply: asyncio.Future[Answers | None] = asyncio.get_running_loop().create_future()
        self._inbox.put(
            QuestionNeeded(items=items, asked_of=asked_of, reply=reply, everyone=everyone)
        )
        answers = await self._wait(
            reply, cancel, self._question_wait_s, "nobody answered in 30 minutes"
        )
        if answers is None:
            raise Unanswered(
                "the person skipped the question; go on with your best judgment "
                "and say what you assumed"
            )
        return Answered(answers.texts, answers.by, answers.host)

    async def delegate(
        self,
        helper: Helper,
        task: str,
        emit: Callable[[str], None],
        cancel: asyncio.Event,
        kind: DelegationKind = DelegationKind.TASK,
    ) -> str:
        reply: asyncio.Future[DelegationResult] = asyncio.get_running_loop().create_future()
        self._inbox.put(
            DelegationNeeded(
                participant_id=helper.participant_id,
                task=task,
                kind=kind,
                emit=emit,
                reply=reply,
            )
        )
        result = await self._wait(
            reply, cancel, self._task_wait_s, f"{helper.name}'s agent did not finish in 30 minutes"
        )
        match result.outcome:
            case DelegationOutcome.DONE if result.report:
                return result.report
            case DelegationOutcome.DECLINED:
                what = "question" if kind is DelegationKind.QUESTION else "task"
                raise Unanswered(
                    f"{helper.name} turned the {what} down; do it yourself or ask someone else"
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


async def lent_run(
    people: "InboxPeople",
    helper: Helper,
    text: str,
    call_id: str,
    cancel: asyncio.Event,
) -> AsyncIterator[AgentEvent]:
    """A guest's prompt answered by the agent they lend, as a run the room sees: one teammate
    call whose live lines are their agent's steps and whose result is its report."""
    call = ToolCallView(
        id=call_id,
        name=TEAMMATE_TOOL,
        risk=ToolRisk.EXEC,
        subject=f"{helper.name}: {' '.join(text.split())[:120]}",
        args={"person": helper.name, "task": text},
    )
    yield ToolStart(call=call)
    lines: asyncio.Queue[str] = asyncio.Queue()
    yield ToolOutput(call_id=call_id, chunk=f"{helper.name}'s {helper.agent}\n")
    work = asyncio.ensure_future(people.delegate(helper, text, lines.put_nowait, cancel))
    while not work.done():
        getting = asyncio.ensure_future(lines.get())
        await asyncio.wait({work, getting}, return_when=asyncio.FIRST_COMPLETED)
        if getting.done():
            yield ToolOutput(call_id=call_id, chunk=getting.result())
        else:
            getting.cancel()
    while not lines.empty():
        yield ToolOutput(call_id=call_id, chunk=lines.get_nowait())
    try:
        report = work.result()
    except Unanswered as reason:
        yield ToolEnd(call_id=call_id, result=ToolResult(str(reason), is_error=True))
        reason_end = RunEndReason.ABORTED if cancel.is_set() else RunEndReason.STOP
        yield RunEnd(reason=reason_end, usage=Usage(), error=None)
        return
    yield ToolEnd(
        call_id=call_id, result=ToolResult(f"{report}\n\n[{helper.name} · {helper.agent}]")
    )
    yield RunEnd(reason=RunEndReason.STOP, usage=Usage())
