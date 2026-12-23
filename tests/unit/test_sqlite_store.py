import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from plural.protocol.events import ParticipantLeft
from plural.storage.jsonl_export import export_jsonl
from plural.storage.sqlite_store import SqliteEventStore

TS = datetime(2026, 10, 22, tzinfo=UTC)


async def test_append_read_and_reopen(tmp_path: Path) -> None:
    path = tmp_path / "s.db"
    store = await SqliteEventStore.open(path)
    for i in range(5):
        record = await store.append(
            ParticipantLeft(participant_id=f"p_{i}"), event_id=f"e_{i}", ts=TS, actor_id=None
        )
        assert record.seq == i + 1
    assert [r.seq for r in await store.read(after=3)] == [4, 5]
    assert [r.seq for r in await store.read(before=5, limit=2)] == [3, 4]
    await store.close()

    reopened = await SqliteEventStore.open(path)
    assert await reopened.last_seq() == 5
    assert await export_jsonl(reopened, tmp_path / "out.jsonl") == 5
    await reopened.close()


async def test_what_a_newer_version_wrote_is_passed_over(tmp_path: Path) -> None:
    path = tmp_path / "s.db"
    store = await SqliteEventStore.open(path)
    for i in range(6):
        await store.append(
            ParticipantLeft(participant_id=f"p_{i}"), event_id=f"e_{i}", ts=TS, actor_id=None
        )
    await store.close()
    db = sqlite3.connect(path)
    db.execute("""UPDATE events SET type = 'a.new', payload = '{"type": "a.new"}' WHERE seq > 4""")
    mode = '{"type": "session.permission_mode_changed", "mode": "one of tomorrow"}'
    db.execute("UPDATE events SET payload = ? WHERE seq = 3", (mode,))
    db.commit()
    db.close()

    store = await SqliteEventStore.open(path)
    try:
        assert [r.seq for r in await store.read()] == [1, 2, 4]
        assert [r.seq for r in await store.read(after=1, limit=2)] == [2, 4]
        # A page of the history is as long as was asked while there is more of it.
        assert [r.seq for r in await store.read(before=7, limit=2)] == [2, 4]
        assert await store.last_seq() == 6
        added = await store.append(
            ParticipantLeft(participant_id="p_9"), event_id="e_9", ts=TS, actor_id=None
        )
        assert added.seq == 7
        assert [r.seq for r in await store.read(after=4)] == [7]
    finally:
        await store.close()
