import asyncio
import json
from collections.abc import Callable, Sequence
from datetime import datetime
from pathlib import Path
from typing import Any, Self

import aiosqlite
import structlog
from pydantic import ValidationError

from plural.protocol.codec import EVENTS
from plural.protocol.events import Event, EventRecord
from plural.protocol.models import Span
from plural.storage.migrations import migrate

log = structlog.get_logger(__name__)

_COLUMNS = "seq, id, ts, actor_id, type, payload"


class SqliteEventStore:
    def __init__(self, db: aiosqlite.Connection) -> None:
        self._db = db
        # Kinds of events met here that this version cannot read, each named once in the log.
        self._unread: set[str] = set()

    @classmethod
    async def open(cls, path: Path) -> Self:
        await asyncio.to_thread(path.parent.mkdir, parents=True, exist_ok=True)
        db = await aiosqlite.connect(path)
        try:
            await db.execute("PRAGMA journal_mode=WAL")
            await db.execute("PRAGMA synchronous=FULL")
            await migrate(db)
        except BaseException:
            # A connection left open keeps its thread, and the host could never exit.
            await db.close()
            raise
        return cls(db)

    async def append(
        self, event: Event, *, event_id: str, ts: datetime, actor_id: str | None
    ) -> EventRecord:
        cursor = await self._db.execute(
            "INSERT INTO events (id, ts, actor_id, type, payload) VALUES (?, ?, ?, ?, ?)",
            (event_id, ts.isoformat(), actor_id, event.type, event.model_dump_json()),
        )
        await self._db.commit()
        if cursor.lastrowid is None:
            raise RuntimeError("event was not stored")
        return EventRecord(seq=cursor.lastrowid, id=event_id, ts=ts, actor_id=actor_id, event=event)

    async def read(
        self, *, after: int = 0, before: int | None = None, limit: int | None = None
    ) -> list[EventRecord]:
        """The records in order. An event this version cannot read, which a newer one wrote, is
        passed over: the others keep their numbers, and `limit` counts what is returned."""
        if before is None:
            query, bounds = "WHERE seq > ? ORDER BY seq", (after,)
        else:
            query, bounds = "WHERE seq > ? AND seq < ? ORDER BY seq DESC", (after, before)
        found: list[EventRecord] = []
        async with self._db.execute(f"SELECT {_COLUMNS} FROM events {query}", bounds) as rows:
            async for row in rows:
                if len(found) == limit:
                    break
                if (record := self._decode(row)) is not None:
                    found.append(record)
        return found if before is None else found[::-1]

    def _decode(self, row: Any) -> EventRecord | None:
        try:
            event = EVENTS.validate_json(row[5])
        except ValidationError:
            if row[4] not in self._unread:
                self._unread.add(row[4])
                log.warning("store.event_skipped", type=row[4], seq=row[0])
            return None
        return EventRecord(
            seq=row[0], id=row[1], ts=datetime.fromisoformat(row[2]), actor_id=row[3], event=event
        )

    async def rewrite(self, change: Callable[[object], object]) -> None:
        """Puts `change` of each payload in its place. What was there before leaves the file."""
        rows = await self._db.execute_fetchall("SELECT payload, seq FROM events")
        changed: list[tuple[str, int]] = []
        for payload, seq in rows:
            before = json.loads(payload)
            if (after := change(before)) != before:
                changed.append((json.dumps(after, ensure_ascii=False), seq))
        await self._db.executemany("UPDATE events SET payload = ? WHERE seq = ?", changed)
        await self._db.commit()
        # The old text would otherwise stay in the free space of the file and in its journal.
        await self._db.execute("VACUUM")
        await self._db.execute_fetchall("PRAGMA wal_checkpoint(TRUNCATE)")

    async def last_seq(self) -> int:
        cursor = await self._db.execute("SELECT COALESCE(MAX(seq), 0) FROM events")
        row = await cursor.fetchone()
        return int(row[0]) if row else 0

    async def meta(self, key: str) -> str | None:
        cursor = await self._db.execute("SELECT value FROM meta WHERE key = ?", (key,))
        row = await cursor.fetchone()
        return str(row[0]) if row else None

    async def set_meta(self, key: str, value: str) -> None:
        await self._db.execute(
            "INSERT INTO meta (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
        await self._db.commit()

    async def save_spans(self, spans: Sequence[Span]) -> None:
        """Store spans, replacing the earlier state of any that changed. One commit for all."""
        if not spans:
            return
        await self._db.executemany(
            "INSERT INTO spans (id, run_id, parent_id, started_ms, payload) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET payload = excluded.payload",
            [
                (span.id, span.run_id, span.parent_id, span.started_ms, span.model_dump_json())
                for span in spans
            ],
        )
        await self._db.commit()

    async def read_spans(self, run_id: str | None = None, *, limit: int = 5000) -> list[Span]:
        """One run's spans, or the newest spans of every run, oldest first."""
        if run_id is not None:
            rows = await self._db.execute_fetchall(
                "SELECT payload FROM spans WHERE run_id = ? ORDER BY started_ms, rowid LIMIT ?",
                (run_id, limit),
            )
            return [Span.model_validate_json(row[0]) for row in rows]
        rows = await self._db.execute_fetchall(
            "SELECT payload FROM spans ORDER BY started_ms DESC, rowid DESC LIMIT ?", (limit,)
        )
        return [Span.model_validate_json(row[0]) for row in reversed(list(rows))]

    async def trace_runs(self, *, limit: int = 30) -> list[Span]:
        """The root span of each of the newest runs, newest first."""
        rows = await self._db.execute_fetchall(
            "SELECT payload FROM spans WHERE parent_id IS NULL "
            "ORDER BY started_ms DESC, rowid DESC LIMIT ?",
            (limit,),
        )
        return [Span.model_validate_json(row[0]) for row in rows]

    async def close(self) -> None:
        await self._db.close()
