"""Who connected to the relay and when, for the person who runs it.

Off unless the relay is started with a file for it. It holds no address, key, room id or
account: each is written as a keyed hash, so the same host is the same value next week and
nothing else can be read from it. It never holds a frame.
"""

import asyncio
import hashlib
import os
import secrets
from collections.abc import Callable
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal, Protocol, Self

import aiosqlite
import structlog

Kind = Literal["host_connected", "host_left", "guest_joined", "guest_left"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS events (
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    room TEXT NOT NULL,
    host TEXT NOT NULL,
    peer TEXT NOT NULL,
    conn TEXT,
    account TEXT
);
CREATE INDEX IF NOT EXISTS events_host ON events (host, at);
"""
QUEUE_SIZE = 10_000
BATCH = 500

log = structlog.get_logger(__name__)

type Row = tuple[str, str, str, str, str, str | None, str | None]


class Journal(Protocol):
    def record(
        self,
        kind: Kind,
        *,
        room: str,
        host: str,
        peer: str,
        conn: str | None = None,
        account: str | None = None,
    ) -> None: ...


class NoJournal:
    def record(
        self,
        kind: Kind,
        *,
        room: str,
        host: str,
        peer: str,
        conn: str | None = None,
        account: str | None = None,
    ) -> None:
        return None


class SqliteJournal:
    def __init__(
        self, db: aiosqlite.Connection, salt: bytes, clock: Callable[[], datetime]
    ) -> None:
        self._db = db
        self._salt = salt
        self._clock = clock
        self._queue: asyncio.Queue[Row | None] = asyncio.Queue(maxsize=QUEUE_SIZE)
        self._writer = asyncio.create_task(self._write())
        self.dropped = 0

    @classmethod
    async def open(
        cls, path: Path, *, clock: Callable[[], datetime] = lambda: datetime.now(UTC)
    ) -> Self:
        if str(path) != ":memory:":
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            os.close(os.open(path, os.O_WRONLY | os.O_CREAT, 0o600))
        db = await aiosqlite.connect(path)
        try:
            await db.executescript(SCHEMA)
            await db.execute(
                "INSERT OR IGNORE INTO meta (key, value) VALUES ('salt', ?)",
                (secrets.token_bytes(32),),
            )
            await db.commit()
            async with db.execute("SELECT value FROM meta WHERE key = 'salt'") as cursor:
                row = await cursor.fetchone()
            assert row is not None
            salt = bytes(row[0])
        except BaseException:
            # A connection left open keeps its thread, and the relay could never exit.
            await db.close()
            raise
        return cls(db, salt, clock)

    def record(
        self,
        kind: Kind,
        *,
        room: str,
        host: str,
        peer: str,
        conn: str | None = None,
        account: str | None = None,
    ) -> None:
        """Queues one line. A full queue drops it: the journal never slows a room down."""
        row: Row = (
            self._clock().isoformat(timespec="seconds"),
            kind,
            self._hashed(room),
            self._hashed(host),
            self._hashed(peer),
            conn,
            None if account is None else self._hashed(account),
        )
        try:
            self._queue.put_nowait(row)
        except asyncio.QueueFull:
            self.dropped += 1

    async def close(self) -> None:
        await self._queue.put(None)
        with suppress(asyncio.CancelledError):
            await self._writer
        await self._db.close()

    def _hashed(self, value: str) -> str:
        return hashlib.blake2b(value.encode(), key=self._salt, digest_size=8).hexdigest()

    async def _write(self) -> None:
        while True:
            first = await self._queue.get()
            rows = [first]
            while len(rows) < BATCH and not self._queue.empty():
                rows.append(self._queue.get_nowait())
            kept = [row for row in rows if row is not None]
            try:
                if kept:
                    await self._db.executemany(
                        "INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?)", kept
                    )
                    await self._db.commit()
            except aiosqlite.Error:
                log.exception("relay.journal_write_failed", lost=len(kept))
            if len(kept) < len(rows):
                return
