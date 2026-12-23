from collections.abc import Iterable
from datetime import datetime

from plural.core.errors import Conflict, NotFound, TryLater
from plural.protocol.events import AdmissionChanged, JoinRequested, JoinResolved
from plural.protocol.models import (
    AdmissionMode,
    JoinDecision,
    JoinRequestView,
    Participant,
    Role,
    SessionState,
)
from plural.protocol.relay import NO_ROOM

# Whoever came by the link to watch: it goes to many people nobody knows one by one, so together
# they leave places for the others. The prefix stays with the room through a restart or a handover.
WATCHER_PREFIX = "p_watch_"
# shortcut: two fewer than the ten connections a relay from before 0.4.15 takes for a room; raise
# it once those are gone.
MAX_WATCHERS = 8
MAX_WATCHERS_ASKING = 2


def shown_name(name: str | None) -> str:
    """A name as someone gives it, on one line and without what does not show: characters that turn
    the text around or take no space make one person look like another. Empty if nothing is left."""
    return " ".join("".join(c for c in name or "" if c.isprintable() or c.isspace()).split())


def only_watches(person: Participant) -> bool:
    """Came by the link to watch, and the host has not let them write since."""
    return person.role is Role.VIEWER and person.id.startswith(WATCHER_PREFIX)


def asks_as(state: SessionState, participant_id: str) -> str:
    """Whom a request counts for. Those who came by the link to watch ask as one: a new name is a
    page reload away for them, so a limit for each would hold nobody."""
    person = state.participants.get(participant_id)
    return WATCHER_PREFIX if person is not None and only_watches(person) else participant_id


def too_many_watchers_ask(state: SessionState, participant_id: str, waiting: Iterable[str]) -> bool:
    """The host's few places for open requests are not all theirs."""
    return (
        asks_as(state, participant_id) == WATCHER_PREFIX
        and sum(asks_as(state, other) == WATCHER_PREFIX for other in waiting) >= MAX_WATCHERS_ASKING
    )


def is_full(state: SessionState, limit: int) -> bool:
    return sum(person.connected for person in state.participants.values()) >= limit


def take_place(state: SessionState, person: Participant, *, limit: int) -> None:
    """Somebody who was in the room before has a place; the link to watch keeps none for anyone."""
    known = state.participants.get(person.id)
    if known is None and is_full(state, limit):
        raise TryLater(NO_ROOM)
    if only_watches(person) and not (known is not None and known.connected):
        here = (other for other in state.participants.values() if other.connected)
        if sum(only_watches(other) for other in here) >= MAX_WATCHERS:
            raise TryLater(NO_ROOM)


def request(
    state: SessionState,
    *,
    request_id: str,
    name: str,
    client: str,
    now: datetime,
    limit: int,
) -> JoinRequested:
    if len(state.join_requests) >= limit:
        raise Conflict("too many people are waiting to join, try again in a minute")
    view = JoinRequestView(id=request_id, name=name, client=client, requested_at=now)
    return JoinRequested(request=view)


def resolve(
    state: SessionState, request_id: str, decision: JoinDecision, decided_by: str | None
) -> JoinResolved:
    if request_id not in state.join_requests:
        raise NotFound("that join request is gone")
    return JoinResolved(request_id=request_id, decision=decision, decided_by=decided_by)


def abandon_all(state: SessionState, decision: JoinDecision) -> tuple[JoinResolved, ...]:
    return tuple(
        JoinResolved(request_id=request_id, decision=decision) for request_id in state.join_requests
    )


def set_admission(state: SessionState, mode: AdmissionMode) -> AdmissionChanged | None:
    return None if state.admission is mode else AdmissionChanged(mode=mode)
