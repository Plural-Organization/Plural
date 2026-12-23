"""Lets members of an organization into a shared room (ADR 0025).

The hub's pass says who someone is. Whether they may be, or stay, in the room is asked of the hub
and never worked out from member lists here.
"""

import asyncio
import json
import os
import tempfile
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import cast

import structlog
from pydantic import ValidationError

from plural.core.errors import Conflict, Forbidden, Unauthorized
from plural.core.joins import shown_name
from plural.core.ports import Clock
from plural.host.hub import GONE, HubRefused, HubUnreachable, RoomHub
from plural.protocol.commands import HubProof
from plural.protocol.hub import RoomAccess, RoomAccessRequest, RoomPassClaims
from plural.security.accounts_key import AccountsKey
from plural.security.entitlement import InvalidEntitlement
from plural.security.identity import normalize_url, room_join_message, verify_signature
from plural.security.private import owner_only
from plural.security.replay import ReplayGuard

log = structlog.get_logger(__name__)

PARTICIPANT_PREFIX = "p_hub_"
SWEEP_S = 30.0
# The most one question to the hub carries.
ASK_AT_MOST = 100


def participant_id_of(account: str) -> str:
    """One person is one participant, on every device they join from."""
    return PARTICIPANT_PREFIX + account


def account_of(participant_id: str) -> str | None:
    """The account of someone who came through the hub; None for anyone else."""
    if not participant_id.startswith(PARTICIPANT_PREFIX):
        return None
    return participant_id.removeprefix(PARTICIPANT_PREFIX)


@dataclass(frozen=True, slots=True)
class HubMember:
    account: str
    name: str


@dataclass(frozen=True, slots=True)
class HubAnswer:
    """What the hub said about the accounts it was asked about."""

    # Those who may be in the room; None when the hub could not be asked.
    allowed: frozenset[str] | None = None
    # The room is no longer shown on the hub: nobody who came through it stays.
    gone: bool = False
    # The hub could not be asked, and that is still being waited out.
    patient: bool = False


class HubAdmission:
    def __init__(
        self,
        *,
        room: str,
        channel: Callable[[], str | None],
        client: RoomHub,
        key: AccountsKey,
        clock: Clock,
        urls: Iterable[str],
        banned: Iterable[str] = (),
        writers: Path | None = None,
        owner: str | None = None,
        sweep_s: float = SWEEP_S,
        grace_s: float = 300.0,
        spacing_s: float = 1.0,
        skew_s: int = 60,
    ) -> None:
        self._room = room
        self._channel = channel
        self._client = client
        self._key = key
        self._clock = clock
        self._urls = frozenset(normalize_url(url) for url in urls)
        self._banned = set(banned)
        self._writers = writers
        # The account this computer is signed in to: its holder may pair a new device (ADR 0039).
        self.owner = owner
        self.sweep_s = sweep_s
        self._grace = timedelta(seconds=grace_s)
        # Reconnecting over and over must not spend the requests the hub allows this computer.
        self._spacing_s = spacing_s
        self._next_at = 0.0
        self._answered = False
        self._silent_since: datetime | None = None
        self._skew_s = skew_s
        self._replays = ReplayGuard(timedelta(seconds=2 * skew_s))

    def start(self) -> None:
        self._key.start()

    async def stop(self) -> None:
        await self._key.stop()

    @property
    def banned(self) -> tuple[str, ...]:
        return tuple(sorted(self._banned))

    def ban(self, account: str) -> None:
        self._banned.add(account)

    def is_banned(self, account: str) -> bool:
        return account in self._banned

    def writes(self, account: str) -> bool:
        """The host let them write in a room of this channel: they write in its other rooms too.
        Never across channels, and so never across organizations."""
        channel = self._channel()
        return channel is not None and account in self._read_writers().get(channel, ())

    def let_write(self, account: str, writes: bool) -> None:
        channel = self._channel()
        if self._writers is None or channel is None:
            return
        # shortcut: rooms of one computer write this file without a lock, so two decisions in
        # the same instant may lose one; a lock is worth it if that is ever seen.
        channels = self._read_writers()
        accounts = set(channels.get(channel, ()))
        changed = accounts | {account} if writes else accounts - {account}
        if changed == accounts:
            return
        kept = {**channels, channel: sorted(changed)}
        self._writers.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", dir=self._writers.parent, delete=False
        ) as file:
            owner_only(file.fileno())
            json.dump({name: people for name, people in sorted(kept.items()) if people}, file)
        os.replace(file.name, self._writers)

    def _read_writers(self) -> dict[str, tuple[str, ...]]:
        """By channel. Read each time: another room of this computer may have decided since. The
        list of 0.4.7, kept for the whole computer, says no channel, so it counts for none."""
        if self._writers is None:
            return {}
        try:
            stored: object = json.loads(self._writers.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if not isinstance(stored, dict):
            return {}
        return {
            channel: tuple(item for item in cast("list[object]", people) if isinstance(item, str))
            for channel, people in cast("dict[object, object]", stored).items()
            if isinstance(channel, str) and isinstance(people, list)
        }

    def admit(self, proof: HubProof) -> HubMember:
        """Everything that can be checked without asking the hub."""
        now = self._key.now()
        channel = self._channel()
        if channel is None:
            raise Forbidden("this session is no longer shared on the hub")
        claims = self._claims(proof.room_pass, now)
        if claims.room != self._room or claims.channel != channel:
            raise Unauthorized("that pass is for another room")
        message = room_join_message(proof.url, self._room, proof.ts, proof.nonce)
        if not verify_signature(claims.holder, message, proof.proof):
            raise Unauthorized("could not prove that this pass is yours")
        if normalize_url(proof.url) not in self._urls:
            raise Unauthorized("that proof was made for another address")
        if abs(int(now.timestamp()) - proof.ts) > self._skew_s:
            raise Unauthorized("your clock is off by more than a minute")
        if not self._replays.fresh(f"{claims.holder}:{proof.nonce}", now):
            raise Unauthorized("this join was already used")
        if claims.account in self._banned:
            raise Forbidden("the host removed you from this session")
        return HubMember(claims.account, shown_name(claims.name) or "member")

    def _claims(self, room_pass: str, now: datetime) -> RoomPassClaims:
        verifier = self._key.verifier
        if verifier is None:
            raise Conflict("cannot check passes yet, try again")
        try:
            return verifier.room_pass(room_pass, now=now)
        except InvalidEntitlement as error:
            if error.reason in ("forged", "expired"):
                # The accounts service may have a new key since it was last read, or this
                # computer's clock was set and its difference from the service's is another now.
                self._key.suspect()
            raise Unauthorized(f"your pass into this room is not valid: {error.reason}") from error

    async def ask(self, accounts: frozenset[str]) -> HubAnswer:
        """Never raises: a hub that cannot be asked is an answer too."""
        await asyncio.sleep(max(0.0, self._next_at - time.monotonic()))
        self._next_at = time.monotonic() + self._spacing_s
        channel = self._channel()
        if channel is None:
            return HubAnswer(gone=True)
        path = f"/v1/channels/{channel}/rooms/{self._room}/access"
        wanted = sorted(accounts)
        allowed: set[str] = set()
        try:
            for start in range(0, len(wanted), ASK_AT_MOST):
                body = RoomAccessRequest(accounts=tuple(wanted[start : start + ASK_AT_MOST]))
                reply = await self._client.request("POST", path, body)
                allowed.update(RoomAccess.model_validate_json(reply).accounts)
        except HubRefused as error:
            if error.code in GONE:
                return HubAnswer(gone=True)
            return self._silent(error)
        except (HubUnreachable, ValidationError) as error:
            return self._silent(error)
        except Exception as error:
            log.exception("hub.access_failed")
            return self._silent(error)
        self._answered, self._silent_since = True, None
        return HubAnswer(allowed=frozenset(allowed) - self._banned)

    def _silent(self, error: Exception) -> HubAnswer:
        log.warning("hub.access_unanswered", reason=str(error))
        now = self._clock.now()
        self._silent_since = self._silent_since or now
        # Only a hub that has answered this host once is waited out.
        return HubAnswer(patient=self._answered and now - self._silent_since <= self._grace)
