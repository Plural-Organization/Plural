"""The agent and the people in the room: questions it asks them, and tasks it hands to the agents
they lend. These functions check a command against the session and say what happened."""

from datetime import datetime

from plural.core.errors import Conflict, Forbidden, Invalid, NotFound
from plural.protocol.events import (
    DelegationAccepted,
    DelegationFinished,
    HelperChanged,
    QuestionAnswered,
)
from plural.protocol.models import (
    DelegationOutcome,
    DelegationStatus,
    HelperView,
    Participant,
    Role,
    SessionState,
)

# What a person may type when none of the offered answers fits.
OTHER_PREFIX = "Other: "


def answer(
    state: SessionState, participant: Participant, question_id: str, answers: tuple[str, ...] | None
) -> QuestionAnswered:
    question = state.questions.get(question_id)
    if question is None:
        raise NotFound("that question is no longer open")
    if question.everyone:
        # A viewer watches; the room's question is for the people who work in it.
        if participant.role is Role.VIEWER:
            raise Forbidden("a viewer does not answer the agent")
    elif participant.id != question.asked_of and participant.role is not Role.HOST:
        raise Forbidden("the agent asked someone else")
    if answers is None:
        return QuestionAnswered(question_id=question_id, answered_by=participant.id, skipped=True)
    if len(answers) != len(question.items):
        raise Invalid(f"answer each of the {len(question.items)} questions")
    cleaned = tuple(" ".join(text.split()) for text in answers)
    if any(not text for text in cleaned):
        raise Invalid("every question needs an answer, or skip them all")
    return QuestionAnswered(question_id=question_id, answers=cleaned, answered_by=participant.id)


def lend(
    state: SessionState, participant: Participant, agent: str | None, now: datetime
) -> HelperChanged:
    if agent is None:
        if participant.id not in state.helpers:
            raise Conflict("you are not lending your agent")
        return HelperChanged(participant_id=participant.id, helper=None)
    label = " ".join(agent.split())
    if not label:
        raise Invalid("say which agent you lend")
    return HelperChanged(
        participant_id=participant.id,
        helper=HelperView(participant_id=participant.id, agent=label, since=now),
    )


def accept(state: SessionState, participant: Participant, delegation_id: str) -> DelegationAccepted:
    delegation = _mine(state, participant, delegation_id)
    if delegation.status is not DelegationStatus.WAITING:
        raise Conflict("you already took this task")
    return DelegationAccepted(delegation_id=delegation_id)


def finish(
    state: SessionState,
    participant: Participant,
    delegation_id: str,
    *,
    report: str | None,
    error: str | None,
    declined: bool,
) -> DelegationFinished:
    delegation = _mine(state, participant, delegation_id)
    if declined:
        outcome = DelegationOutcome.DECLINED
    elif report is not None and report.strip():
        outcome = DelegationOutcome.DONE
    else:
        outcome = DelegationOutcome.FAILED
        error = error or "the agent wrote no report"
    return DelegationFinished(
        delegation_id=delegation_id,
        to=delegation.to,
        outcome=outcome,
        error=None if outcome is DelegationOutcome.DONE else error,
    )


def _mine(state: SessionState, participant: Participant, delegation_id: str):
    delegation = state.delegations.get(delegation_id)
    if delegation is None:
        raise NotFound("that task is no longer open")
    if delegation.to != participant.id:
        raise Forbidden("this task went to someone else")
    return delegation
