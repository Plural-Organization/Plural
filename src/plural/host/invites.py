import hmac
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta
from urllib.parse import urlencode

from plural.core.errors import Unauthorized
from plural.core.ports import Clock
from plural.protocol.models import Role


@dataclass(frozen=True, slots=True)
class Invite:
    code: str
    role: Role
    expires_at: datetime
    link: str


@dataclass(slots=True)
class RoomAddress:
    """Where a room is, and the key its host proves to whoever comes (ADR 0037). The room has one,
    and its `url` changes when the relay is turned on or off (ADR 0038)."""

    url: str
    host_key: str

    def link(self, **asked: str) -> str:
        return f"{self.url}?{urlencode({**asked, 'key': self.host_key})}"


class InviteBook:
    def __init__(self, *, clock: Clock, address: RoomAddress) -> None:
        self._clock = clock
        self._address = address
        self._invites: dict[str, Invite] = {}

    def create(self, role: Role, ttl_s: int) -> Invite:
        code = secrets.token_urlsafe(12)
        invite = Invite(
            code=code,
            role=role,
            expires_at=self._clock.now() + timedelta(seconds=ttl_s),
            link=self._address.link(invite=code),
        )
        self._invites[code] = invite
        return invite

    def redeem(self, code: str) -> Invite:
        invite = self._invites.pop(code, None)
        if invite is None or invite.expires_at <= self._clock.now():
            raise Unauthorized("invite is invalid or expired")
        return invite


class RoomLink:
    def __init__(self, *, code: str, address: RoomAddress) -> None:
        self._code = code
        self._address = address

    @property
    def code(self) -> str:
        return self._code

    @property
    def link(self) -> str:
        return self._address.link(join=self._code)

    def matches(self, candidate: str) -> bool:
        return hmac.compare_digest(candidate.encode(), self._code.encode())

    def rotate(self) -> str:
        self._code = secrets.token_urlsafe(18)
        return self._code
