import hmac
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta

from plural.core.errors import Unauthorized
from plural.core.ports import Clock
from plural.protocol.models import Role


@dataclass(frozen=True, slots=True)
class Invite:
    code: str
    role: Role
    expires_at: datetime
    link: str


class InviteBook:
    def __init__(self, *, clock: Clock, link_base: str) -> None:
        self._clock = clock
        # Where the room is reached now: it changes when the relay is turned on or off.
        self.link_base = link_base
        self._invites: dict[str, Invite] = {}

    def create(self, role: Role, ttl_s: int) -> Invite:
        code = secrets.token_urlsafe(12)
        invite = Invite(
            code=code,
            role=role,
            expires_at=self._clock.now() + timedelta(seconds=ttl_s),
            link=f"{self.link_base}?invite={code}",
        )
        self._invites[code] = invite
        return invite

    def redeem(self, code: str) -> Invite:
        invite = self._invites.pop(code, None)
        if invite is None or invite.expires_at <= self._clock.now():
            raise Unauthorized("invite is invalid or expired")
        return invite


class RoomLink:
    def __init__(self, *, code: str, link_base: str) -> None:
        self._code = code
        self.link_base = link_base

    @property
    def code(self) -> str:
        return self._code

    @property
    def link(self) -> str:
        return f"{self.link_base}?join={self._code}"

    def matches(self, candidate: str) -> bool:
        return hmac.compare_digest(candidate.encode(), self._code.encode())

    def rotate(self) -> str:
        self._code = secrets.token_urlsafe(18)
        return self._code
