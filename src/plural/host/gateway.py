import hashlib
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta

from plural.core.errors import TokenExpired, Unauthorized
from plural.core.joins import WATCHER_PREFIX, only_watches, shown_name
from plural.core.ports import Clock, IdGenerator
from plural.host.hub_admission import account_of
from plural.host.invites import InviteBook, RoomLink
from plural.protocol.capability import CapabilityClaims
from plural.protocol.commands import SessionHello
from plural.protocol.models import (
    HOST_PARTICIPANT_ID,
    AdmissionMode,
    Participant,
    Role,
    SessionState,
)
from plural.security.tokens import ExpiredToken, InvalidToken, TokenSigner, TokenVerifier


@dataclass(frozen=True, slots=True)
class Admission:
    participant: Participant
    token: str


@dataclass(frozen=True, slots=True)
class NeedsApproval:
    name: str
    client: str
    # Who comes back, when their token ran out while they were away.
    person: Participant | None = None


class Gateway:
    def __init__(
        self,
        *,
        room: str,
        signer: TokenSigner,
        invites: InviteBook,
        link: RoomLink,
        ids: IdGenerator,
        clock: Clock,
        token_ttl_s: int,
        previous_hosts: Mapping[str, str] | None = None,
        issued: Mapping[str, str] | None = None,
    ) -> None:
        # The keys of hosts that handed this room over, each with the participant it became.
        self._previous = dict(previous_hosts or {})
        # Digests of the tokens let into this room, each with its expiry. They travel with the log.
        self._issued = dict(issued or {})
        self._room = room
        self._signer = signer
        self._invites = invites
        self._link = link
        self._ids = ids
        self._clock = clock
        self._ttl = timedelta(seconds=token_ttl_s)

    def issue(self, participant: Participant, *, device: str | None = None) -> str:
        now = self._clock.now()
        claims = CapabilityClaims(
            room=self._room,
            participant=participant.id,
            role=participant.role,
            iat=now,
            exp=now + self._ttl,
            jti=self._ids.new("t_"),
            device=device,
        )
        return self._signer.sign(claims)

    @property
    def ttl_s(self) -> float:
        return self._ttl.total_seconds()

    @property
    def issued(self) -> dict[str, str]:
        return dict(self._issued)

    def remember(self, token: str) -> bool:
        """Records a token this host signed and let in. True when the record changed."""
        digest, now = _digest(token), self._clock.now()
        if digest in self._issued:
            return False
        expires = self._signer.verifier.verify(token, now=now).exp
        self._issued = {
            key: until for key, until in self._issued.items() if datetime.fromisoformat(until) > now
        }
        self._issued[digest] = expires.isoformat()
        return True

    def admit_approved(self, name: str, role: Role) -> Admission:
        participant = Participant(id=self._ids.new("p_"), name=name, role=role)
        return Admission(participant, self.issue(participant))

    def admit_device(self, key: str, state: SessionState) -> Admission:
        """A device the computer's list gives host rights, proven on this connection (ADR 0039). It
        is the host, one more connection of `p_host`, and its token holds only with its key."""
        host = state.participants[HOST_PARTICIPANT_ID]
        return Admission(host, self.issue(host, device=key))

    def admit(self, hello: SessionHello, state: SessionState) -> Admission | NeedsApproval:
        if hello.token is not None:
            try:
                participant = self.identify(hello.token, state)
            except TokenExpired as expired:
                return self._again(expired, hello, state)
            return Admission(participant, self._current(hello.token, participant))
        if hello.invite is not None:
            invite = self._invites.redeem(hello.invite)
            participant = Participant(
                id=self._ids.new(WATCHER_PREFIX if invite.watching else "p_"),
                name=shown_name(hello.name) or "guest",
                role=invite.role,
            )
            return Admission(participant, self.issue(participant))
        if hello.join is not None:
            if not self._link.matches(hello.join):
                raise Unauthorized(
                    "this room link is no longer valid, ask the host for the new one"
                )
            name = shown_name(hello.name) or "guest"
            if state.admission is AdmissionMode.OPEN:
                return self.admit_approved(name, Role.PARTICIPANT)
            return NeedsApproval(name=name, client=_client(hello))
        raise Unauthorized("an invite, the room link or a token is required")

    def _again(
        self, expired: TokenExpired, hello: SessionHello, state: SessionState
    ) -> Admission | NeedsApproval:
        """A token that ran out says who comes back, and no longer lets them in: the link of an open
        room does, or the host, who is asked as for anyone at the door."""
        person = expired.person
        if (
            person is None
            or person.id == HOST_PARTICIPANT_ID
            or account_of(person.id) is not None
            or only_watches(person)
        ):
            # Theirs is another way in: the computer's own link, a pass from the hub, the link to
            # watch that the host gives out now.
            raise expired
        if (
            state.admission is AdmissionMode.OPEN
            and hello.join is not None
            and self._link.matches(hello.join)
        ):
            return Admission(person, self.issue(person))
        if not hello.knock:
            raise expired
        return NeedsApproval(name=person.name, client=_client(hello), person=person)

    def _current(self, token: str, participant: Participant) -> str:
        """The token to go on with: one an earlier host signed is swapped for one of this host's."""
        try:
            self._signer.verifier.verify(token, now=self._clock.now())
        except InvalidToken:
            return self.issue(participant)
        return token

    def identify(
        self,
        token: str,
        state: SessionState,
        *,
        device: str | None = None,
        bound: str | None = None,
    ) -> Participant:
        """`device`: the key this connection proved it holds, if any. `bound`: who it was let in
        as. A token that ran out still names that person there: the connection is sent a fresh one
        in any case, and after the computer slept a command can come before it."""
        ours, ran_out = True, False
        try:
            claims = self._signer.verifier.verify(token, now=self._clock.now())
            person = claims.participant
        except ExpiredToken as error:
            claims, person, ran_out = error.claims, error.claims.participant, True
        except InvalidToken as error:
            claims, person, ran_out = self._identify_before(token, error)
            ours = False
        if claims.device is not None and claims.device != device:
            # Stolen alone, a device's token is worth nothing.
            raise Unauthorized("this token works only from its device")
        if claims.room != self._room:
            raise Unauthorized("token belongs to another room")
        participant = state.participants.get(person)
        if participant is None:
            raise Unauthorized("access revoked")
        if ran_out and participant.id != bound:
            # An earlier host still has its key, so its word alone does not say who is at the door.
            raise TokenExpired(participant if ours else None)
        return participant

    def _identify_before(
        self, token: str, refusal: InvalidToken
    ) -> tuple[CapabilityClaims, str, bool]:
        """A token a host before this one signed, whom it stands for, and whether it ran out. The
        host's own token (`p_host`) was its holder's, who is a participant now, so it stands for
        them and never for the host.

        That host still has its key, so a signature is not enough: only a token the room had
        already seen when it was handed over counts, or one that ran out, which lets nobody in."""
        known = _digest(token) in self._issued
        for key, former in self._previous.items():
            ran_out = False
            try:
                claims = TokenVerifier.from_b64(key).verify(token, now=self._clock.now())
            except ExpiredToken as error:
                claims, ran_out = error.claims, True
            except (InvalidToken, ValueError):
                continue
            if claims.device is not None or not (known or ran_out):
                # A device has host rights on that computer, not on this one.
                break
            was_host = claims.participant == HOST_PARTICIPANT_ID
            return claims, former if was_host else claims.participant, ran_out
        raise Unauthorized(str(refusal)) from refusal


def _client(hello: SessionHello) -> str:
    return f"{hello.client.kind} {hello.client.version}"


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()
