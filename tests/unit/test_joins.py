from datetime import UTC, datetime, timedelta

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from plural.core import joins, visibility
from plural.core.errors import Conflict, NotFound, TokenExpired, Unauthorized
from plural.core.state import reduce
from plural.host.gateway import Admission, Gateway, NeedsApproval
from plural.host.hub_admission import participant_id_of
from plural.host.invites import InviteBook, RoomAddress, RoomLink, kept_watching
from plural.host.system import wait_until
from plural.protocol.commands import ClientInfo, SessionHello
from plural.protocol.events import ChatPosted, Event, EventRecord, JoinRequested, JoinResolved
from plural.protocol.models import (
    HOST_PARTICIPANT_ID,
    AdmissionMode,
    JoinDecision,
    Participant,
    Role,
    SessionState,
)
from plural.security.tokens import TokenSigner

NOW = datetime(2026, 10, 28, 12, 0, tzinfo=UTC)


class Clock:
    def __init__(self) -> None:
        self.at = NOW

    def now(self) -> datetime:
        return self.at


class Ids:
    def __init__(self) -> None:
        self.count = 0

    def new(self, prefix: str) -> str:
        self.count += 1
        return f"{prefix}{self.count}"


def record(seq: int, event: Event) -> EventRecord:
    return EventRecord(seq=seq, id=f"e{seq}", ts=NOW, actor_id=None, event=event)


def ask(
    state: SessionState, name: str = "Dana", request_id: str = "j_1", limit: int = 5
) -> JoinRequested:
    return joins.request(
        state, request_id=request_id, name=name, client="tui 0.2.2", now=NOW, limit=limit
    )


def test_a_request_is_kept_until_it_is_resolved() -> None:
    state = reduce(SessionState(), record(1, ask(SessionState())))
    assert list(state.join_requests) == ["j_1"]
    assert state.join_requests["j_1"].name == "Dana"
    resolved = joins.resolve(state, "j_1", JoinDecision.ALLOW, HOST_PARTICIPANT_ID)
    assert reduce(state, record(2, resolved)).join_requests == {}


def test_there_is_a_limit_to_the_people_who_wait() -> None:
    state = SessionState()
    for number in range(3):
        state = reduce(state, record(number + 1, ask(state, request_id=f"j_{number}", limit=3)))
    with pytest.raises(Conflict, match="too many people are waiting"):
        ask(state, request_id="j_9", limit=3)


def test_a_request_that_is_gone_cannot_be_decided() -> None:
    with pytest.raises(NotFound):
        joins.resolve(SessionState(), "j_nope", JoinDecision.ALLOW, None)


def test_everyone_still_waiting_can_be_closed_at_once() -> None:
    state = SessionState()
    for number in range(2):
        state = reduce(state, record(number + 1, ask(state, request_id=f"j_{number}")))
    closed = joins.abandon_all(state, JoinDecision.EXPIRED)
    assert [(c.request_id, c.decision) for c in closed] == [
        ("j_0", JoinDecision.EXPIRED),
        ("j_1", JoinDecision.EXPIRED),
    ]


def test_the_admission_mode_changes_only_when_it_changes() -> None:
    state = SessionState()
    assert joins.set_admission(state, AdmissionMode.APPROVE) is None
    changed = joins.set_admission(state, AdmissionMode.OPEN)
    assert changed is not None
    assert reduce(state, record(1, changed)).admission is AdmissionMode.OPEN


def test_only_the_host_is_told_who_is_waiting() -> None:
    request = ask(SessionState())
    resolved = JoinResolved(request_id="j_1", decision=JoinDecision.DENY)
    for event in (request, resolved):
        assert visibility.visible_to(event, HOST_PARTICIPANT_ID)
        assert not visibility.visible_to(event, "p_alia")
    assert visibility.visible_to(ChatPosted(message_id="c", author_id="p_a", text="x"), "p_alia")


def test_the_state_sent_to_a_guest_does_not_list_the_people_waiting() -> None:
    state = reduce(SessionState(), record(1, ask(SessionState())))
    assert visibility.state_for(state, "p_alia").join_requests == {}
    assert list(visibility.state_for(state, HOST_PARTICIPANT_ID).join_requests) == ["j_1"]


ADDRESS = RoomAddress(url="wss://h/r_1", host_key="k" * 43)


def test_the_room_link_names_its_code_and_can_be_replaced() -> None:
    link = RoomLink(code="CODE-1", address=ADDRESS)
    assert link.link == f"wss://h/r_1?join=CODE-1&key={ADDRESS.host_key}"
    assert link.matches("CODE-1")
    assert not link.matches("code-1")
    assert not link.matches("")
    old = link.code
    assert link.rotate() != old
    assert not link.matches(old)
    assert link.matches(link.code)
    assert len(link.code) >= 20


def signer() -> TokenSigner:
    return TokenSigner(Ed25519PrivateKey.generate())


def gateway(
    clock: Clock | None = None,
    *,
    key: TokenSigner | None = None,
    previous: dict[str, str] | None = None,
) -> Gateway:
    ids = Ids()
    return Gateway(
        room="r_1",
        signer=key or signer(),
        invites=InviteBook(clock=Clock(), address=ADDRESS),
        link=RoomLink(code="CODE-1", address=ADDRESS),
        ids=ids,
        clock=clock or Clock(),
        token_ttl_s=3600,
        previous_hosts=previous,
    )


def hello(
    *, join: str | None = None, token: str | None = None, knock: bool = False
) -> SessionHello:
    client = ClientInfo(kind="tui", version="0.2.2")
    return SessionHello(client=client, name="Dana", join=join, token=token, knock=knock)


def test_the_room_link_asks_for_approval_by_default() -> None:
    result = gateway().admit(hello(join="CODE-1"), SessionState())
    assert result == NeedsApproval(name="Dana", client="tui 0.2.2")


def test_the_room_link_lets_people_in_when_the_room_is_open() -> None:
    state = SessionState(admission=AdmissionMode.OPEN)
    result = gateway().admit(hello(join="CODE-1"), state)
    assert isinstance(result, Admission)
    assert result.participant.role is Role.PARTICIPANT
    assert result.participant.name == "Dana"


def test_a_wrong_room_link_is_refused_whatever_the_mode() -> None:
    for mode in AdmissionMode:
        with pytest.raises(Unauthorized, match="no longer valid"):
            gateway().admit(hello(join="nope"), SessionState(admission=mode))


def test_a_person_who_was_approved_gets_the_role_the_host_chose() -> None:
    gate = gateway()
    viewer = gate.admit_approved("Eve", Role.VIEWER)
    assert viewer.participant.role is Role.VIEWER
    claims = gate.identify(
        viewer.token,
        SessionState(participants={viewer.participant.id: viewer.participant}),
    )
    assert claims.id == viewer.participant.id


def test_a_saved_token_is_not_asked_about_again() -> None:
    gate = gateway()
    person = gate.admit_approved("Eve", Role.PARTICIPANT)
    state = SessionState(participants={person.participant.id: person.participant})
    again = gate.admit(hello(token=person.token, join="CODE-1"), state)
    assert isinstance(again, Admission)
    assert again.participant.id == person.participant.id


def test_without_an_invite_a_link_or_a_token_nothing_is_admitted() -> None:
    with pytest.raises(Unauthorized, match="required"):
        gateway().admit(hello(), SessionState())


class Later:
    def __init__(self) -> None:
        self.at = NOW

    def now(self) -> datetime:
        return self.at


def test_the_watching_link_lets_many_people_in_to_watch_until_it_expires() -> None:
    clock = Later()
    book = InviteBook(clock=clock, address=ADDRESS)
    invite, fresh = book.watching(86_400)
    assert fresh
    assert invite.role is Role.VIEWER
    assert invite.link == f"wss://h/r_1?invite={invite.code}&key={ADDRESS.host_key}"
    assert book.watching(86_400) == (invite, False)
    assert book.redeem(invite.code).role is Role.VIEWER
    assert book.redeem(invite.code).role is Role.VIEWER
    clock.at = NOW + timedelta(days=1)
    with pytest.raises(Unauthorized, match="expired"):
        book.redeem(invite.code)
    renewed, fresh = book.watching(86_400)
    assert fresh
    assert renewed.code != invite.code


def test_the_watching_link_is_kept_and_can_be_withdrawn() -> None:
    first = InviteBook(clock=Clock(), address=ADDRESS)
    invite, _ = first.watching(3600)
    kept = first.kept
    assert kept is not None
    assert kept_watching(f"{kept[0]} {kept[1].isoformat()}") == kept
    assert kept_watching("") is None
    again = InviteBook(clock=Clock(), address=ADDRESS, watching=kept)
    assert again.redeem(invite.code).role is Role.VIEWER
    once = again.create(Role.PARTICIPANT, 3600)
    again.withdraw()
    for code in (invite.code, once.code):
        with pytest.raises(Unauthorized):
            again.redeem(code)


def test_a_one_time_invite_still_works_once() -> None:
    book = InviteBook(clock=Clock(), address=ADDRESS)
    book.watching(3600)
    invite = book.create(Role.PARTICIPANT, 3600)
    assert book.redeem(invite.code).role is Role.PARTICIPANT
    with pytest.raises(Unauthorized):
        book.redeem(invite.code)


def test_a_waiting_request_remembers_when_it_came() -> None:
    later = NOW + timedelta(seconds=30)
    asked = joins.request(
        SessionState(), request_id="j_1", name="Dana", client="web 0.2.2", now=later, limit=5
    )
    assert asked.request.requested_at == later


def test_a_token_that_ran_out_still_works_on_the_connection_it_let_in() -> None:
    clock = Clock()
    doors = gateway(clock)
    alia = Participant(id="p_alia", name="Alia", role=Role.PARTICIPANT)
    state = SessionState(participants={alia.id: alia})
    token, device_token = doors.issue(alia), doors.issue(alia, device="key")
    clock.at = NOW + timedelta(days=1)
    assert doors.identify(token, state, bound="p_alia") == alia
    # Not for coming in, not for someone else, not away from its device, not after a removal.
    for bound in (None, "p_other"):
        with pytest.raises(Unauthorized, match="token expired"):
            doors.identify(token, state, bound=bound)
    with pytest.raises(Unauthorized, match="only from its device"):
        doors.identify(device_token, state, bound="p_alia")
    with pytest.raises(Unauthorized, match="access revoked"):
        doors.identify(token, SessionState(), bound="p_alia")
    with pytest.raises(Unauthorized, match="forged"):
        gateway(clock).identify(token, state, bound="p_alia")


ALIA = Participant(id="p_alia", name="Alia", role=Role.VIEWER)


def came_back_late(person: Participant = ALIA) -> tuple[Gateway, str, SessionState]:
    clock = Clock()
    doors = gateway(clock)
    token = doors.issue(person)
    clock.at = NOW + timedelta(days=2)
    return doors, token, SessionState(participants={person.id: person})


def test_someone_whose_token_ran_out_knocks_as_the_person_they_were() -> None:
    doors, token, state = came_back_late()
    asked = doors.admit(hello(token=token, join="CODE-1", knock=True), state)
    # The name is the room's word, not the one the client says.
    assert asked == NeedsApproval(name="Alia", client="tui 0.2.2", person=ALIA)
    # Their link was replaced since: they were not removed, so the host is asked all the same.
    assert doors.admit(hello(token=token, join="old", knock=True), state) == asked


def test_a_client_nobody_looks_at_does_not_knock_with_a_token_that_ran_out() -> None:
    doors, token, state = came_back_late()
    with pytest.raises(TokenExpired) as refused:
        doors.admit(hello(token=token), state)
    info = refused.value.info()
    assert (info.code, info.message, info.expired) == ("unauthorized", "token expired", True)


def test_an_open_room_takes_them_back_at_once_by_its_link() -> None:
    doors, token, state = came_back_late()
    state = state.model_copy(update={"admission": AdmissionMode.OPEN})
    back = doors.admit(hello(token=token, join="CODE-1"), state)
    assert isinstance(back, Admission)
    assert back.participant == ALIA
    assert doors.identify(back.token, state) == ALIA
    # A link that was withdrawn opens nothing.
    assert isinstance(doors.admit(hello(token=token, join="old", knock=True), state), NeedsApproval)


def test_a_token_that_ran_out_lets_no_removed_person_knock() -> None:
    doors, token, _ = came_back_late()
    with pytest.raises(Unauthorized, match="access revoked") as refused:
        doors.admit(hello(token=token, join="CODE-1", knock=True), SessionState())
    assert not refused.value.info().expired


@pytest.mark.parametrize("person", [HOST_PARTICIPANT_ID, participant_id_of("acc_1")])
def test_the_host_and_people_from_the_hub_come_back_another_way(person: str) -> None:
    doors, token, state = came_back_late(Participant(id=person, name="Bek", role=Role.HOST))
    with pytest.raises(TokenExpired):
        doors.admit(hello(token=token, join="CODE-1", knock=True), state)


def test_an_earlier_hosts_token_that_ran_out_is_no_proof_of_who_knocks() -> None:
    clock, old = Clock(), signer()
    token = gateway(clock, key=old).issue(ALIA)
    state = SessionState(participants={ALIA.id: ALIA})
    now = gateway(clock, previous={old.verifier.public_b64(): "p_was_host"})
    with pytest.raises(Unauthorized, match="forged"):
        now.admit(hello(token=token), state)
    clock.at = NOW + timedelta(days=2)
    with pytest.raises(TokenExpired):
        now.admit(hello(token=token, join="CODE-1", knock=True), state)
    with pytest.raises(Unauthorized, match="access revoked"):
        now.admit(hello(token=token, join="CODE-1", knock=True), SessionState())


async def test_a_wait_ends_by_the_clock_though_the_computer_slept(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = Clock()
    waits: list[float] = []

    async def asleep(seconds: float) -> None:
        # The lid was closed for a night during the second short wait.
        waits.append(seconds)
        clock.at += timedelta(seconds=seconds) if len(waits) < 2 else timedelta(hours=13)

    monkeypatch.setattr("plural.host.system.asyncio.sleep", asleep)
    await wait_until(clock, NOW + timedelta(hours=12))
    assert waits == [15.0, 15.0]


@pytest.mark.parametrize(
    ("given", "shown"),
    [
        ("Alia", "Alia"),
        ("Алия Нур", "Алия Нур"),
        ("Alia\u200b", "Alia"),
        ("\u202eailA", "ailA"),
        ("a\nb\x07", "a b"),
        ("\u200b", "guest"),
        ("   ", "guest"),
        (None, "guest"),
    ],
)
def test_a_name_from_a_link_is_shown_as_it_reads(given: str | None, shown: str) -> None:
    client = ClientInfo(kind="web", version="0.4.15")
    knock = gateway().admit(SessionHello(client=client, join="CODE-1", name=given), SessionState())
    assert isinstance(knock, NeedsApproval)
    assert knock.name == shown
