import hmac
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta
from urllib.parse import urlencode

from plural.core.errors import Unauthorized
from plural.core.ports import Clock
from plural.protocol.models import Role


def kept_watching(value: str | None) -> tuple[str, datetime] | None:
    code, _, until = (value or "").partition(" ")
    return (code, datetime.fromisoformat(until)) if code and until else None


@dataclass(frozen=True, slots=True)
class Invite:
    code: str
    role: Role
    expires_at: datetime
    link: str
    # The link anyone may watch with, not one person's invite.
    watching: bool = False


@dataclass(slots=True)
class RoomAddress:
    """Where a room is, and the key its host proves to whoever comes (ADR 0037). The room has one,
    and its `url` changes when the relay is turned on or off (ADR 0038)."""

    url: str
    host_key: str

    def link(self, **asked: str) -> str:
        return f"{self.url}?{urlencode({**asked, 'key': self.host_key})}"


class InviteBook:
    def __init__(
        self, *, clock: Clock, address: RoomAddress, watching: tuple[str, datetime] | None = None
    ) -> None:
        self._clock = clock
        self._address = address
        self._invites: dict[str, Invite] = {}
        # The one link anyone may watch with until it expires: kept by the host across restarts.
        self._watching = watching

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

    def watching(self, ttl_s: int) -> tuple[Invite, bool]:
        """The link that lets anyone in to watch, the same while it lasts; a new one once it has
        expired. Says whether it is new, for the host to keep it."""
        now = self._clock.now()
        watching = self._watching
        fresh = watching is None or watching[1] <= now
        if watching is None or fresh:
            watching = self._watching = (secrets.token_urlsafe(18), now + timedelta(seconds=ttl_s))
        code, expires_at = watching
        # Built now: the room's address changes when the relay is turned on or off.
        return Invite(code, Role.VIEWER, expires_at, self._address.link(invite=code)), fresh

    @property
    def kept(self) -> tuple[str, datetime] | None:
        return self._watching

    def withdraw(self) -> None:
        """Every invite given out stops working: the one-time ones and the link to watch with."""
        self._invites.clear()
        self._watching = None

    def redeem(self, code: str) -> Invite:
        watching = self._watching
        if watching is not None and hmac.compare_digest(code.encode(), watching[0].encode()):
            if watching[1] <= self._clock.now():
                raise Unauthorized("this link has expired, ask the host for a new one")
            link = self._address.link(invite=code)
            return Invite(watching[0], Role.VIEWER, watching[1], link, watching=True)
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
