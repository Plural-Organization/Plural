"""Which key and account hold a room, kept across the relay's restarts.

Only a host with a valid certificate is remembered: its account says who the room belongs to, so
another account cannot take the room while its host is away, and the owner can come back with a
new key (a reinstall). A host without an account is kept in memory for the room's TTL, as before.
"""

import os
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Self

import aiosqlite
import structlog

log = structlog.get_logger(__name__)

# A room whose host has not been seen for this long is forgotten: room ids are random, so nobody
# can name a room they were never told about, and the table does not grow without end.
KEPT_S = 30 * 24 * 3600.0
# One account keeps at most this many rooms; past it, its least recently seen room is forgotten.
MAX_PER_ACCOUNT = 200
# How often rooms past KEPT_S are dropped while the relay runs, not only when it starts.
PRUNE_EVERY_S = 3600.0

SCHEMA = """
CREATE TABLE IF NOT EXISTS rooms (
    room TEXT PRIMARY KEY,
    key TEXT NOT NULL,
    account TEXT NOT NULL,
    seen_at REAL NOT NULL
);
"""


@dataclass(frozen=True, slots=True)
class Holder:
    key: str
    account: str
    seen_at: float


class RoomKeys:
    """The rooms' holders, in memory, written through to SQLite when a file is given."""

    def __init__(
        self,
        db: aiosqlite.Connection | None = None,
        held: dict[str, Holder] | None = None,
        *,
        clock: Callable[[], float] = time.time,
        kept_s: float = KEPT_S,
        max_per_account: int = MAX_PER_ACCOUNT,
    ) -> None:
        self._db = db
        self._held: dict[str, Holder] = {}
        # Each account's rooms, so holding one more does not look through every account's.
        self._by_account: dict[str, set[str]] = {}
        for room, holder in (held or {}).items():
            self._put(room, holder)
        self._clock = clock
        self._kept_s = kept_s
        self._max_per_account = max_per_account
        self._pruned_at = clock()

    @classmethod
    async def open(
        cls,
        path: Path,
        *,
        clock: Callable[[], float] = time.time,
        kept_s: float = KEPT_S,
        max_per_account: int = MAX_PER_ACCOUNT,
    ) -> Self:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.close(os.open(path, os.O_WRONLY | os.O_CREAT, 0o600))
        db = await aiosqlite.connect(path)
        try:
            await db.executescript(SCHEMA)
            await db.execute("DELETE FROM rooms WHERE seen_at < ?", (clock() - kept_s,))
            await db.commit()
            async with db.execute("SELECT room, key, account, seen_at FROM rooms") as cursor:
                rows = await cursor.fetchall()
        except BaseException:
            # A connection left open keeps its thread, and the relay could never exit.
            await db.close()
            raise
        held = {room: Holder(key, account, seen_at) for room, key, account, seen_at in rows}
        log.info("relay.room_keys_loaded", rooms=len(held))
        return cls(db, held, clock=clock, kept_s=kept_s, max_per_account=max_per_account)

    def get(self, room: str) -> Holder | None:
        holder = self._held.get(room)
        if holder is not None and self._clock() - holder.seen_at > self._kept_s:
            self._remove(room)
            return None
        return holder

    async def reread(self, room: str) -> None:
        """Takes in what the file says of the room now. While one relay replaces another, the old
        one still writes to the file after the new one has loaded it."""
        if self._db is None:
            return
        try:
            async with self._db.execute(
                "SELECT key, account, seen_at FROM rooms WHERE room = ?", (room,)
            ) as cursor:
                row = await cursor.fetchone()
        except aiosqlite.Error:
            log.exception("relay.room_keys_read_failed", room=room)
            return
        if row is None:
            return
        written = Holder(*row)
        known = self._held.get(room)
        # What is in memory may be newer: its write is still on the way, or failed.
        if known is None or written.seen_at > known.seen_at:
            self._put(room, written)

    async def hold(self, room: str, key: str, account: str) -> None:
        """Remembers who holds the room now; called when its host comes and when it leaves."""
        now = self._clock()
        stale = [] if now - self._pruned_at < PRUNE_EVERY_S else self._expired(now)
        for gone in stale:
            self._remove(gone)
        overflow = self._overflow(room, account)
        for gone in overflow:
            self._remove(gone)
        stale += overflow
        holder = Holder(key, account, now)
        self._put(room, holder)
        if self._db is None:
            return
        try:
            await self._db.executemany("DELETE FROM rooms WHERE room = ?", [(r,) for r in stale])
            await self._db.execute(
                "INSERT INTO rooms (room, key, account, seen_at) VALUES (?, ?, ?, ?) "
                "ON CONFLICT (room) DO UPDATE SET key = excluded.key, "
                "account = excluded.account, seen_at = excluded.seen_at",
                (room, holder.key, holder.account, holder.seen_at),
            )
            await self._db.commit()
        except aiosqlite.Error:
            # Kept in memory still: the room stays its host's until the relay restarts.
            log.exception("relay.room_keys_write_failed", room=room)

    def _expired(self, now: float) -> list[str]:
        self._pruned_at = now
        return [room for room, held in self._held.items() if now - held.seen_at > self._kept_s]

    def _overflow(self, room: str, account: str) -> list[str]:
        """The account's least recently seen rooms past its limit, counting `room` as held."""
        others = sorted(
            (self._held[other].seen_at, other)
            for other in self._by_account.get(account, set())
            if other != room
        )
        excess = len(others) + 1 - self._max_per_account
        return [other for _, other in others[: max(0, excess)]]

    async def forget(self, room: str) -> None:
        """The room went to a host without an account: nobody holds it past the relay's memory."""
        if self._remove(room) is None or self._db is None:
            return
        try:
            await self._db.execute("DELETE FROM rooms WHERE room = ?", (room,))
            await self._db.commit()
        except aiosqlite.Error:
            log.exception("relay.room_keys_write_failed", room=room)

    def _put(self, room: str, holder: Holder) -> None:
        self._remove(room)
        self._held[room] = holder
        self._by_account.setdefault(holder.account, set()).add(room)

    def _remove(self, room: str) -> Holder | None:
        holder = self._held.pop(room, None)
        if holder is not None:
            rooms = self._by_account[holder.account]
            rooms.discard(room)
            if not rooms:
                del self._by_account[holder.account]
        return holder

    async def close(self) -> None:
        if self._db is not None:
            await self._db.close()
