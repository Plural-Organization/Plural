import io
import json
import sqlite3
import subprocess
import tarfile
from datetime import UTC, datetime
from pathlib import Path

import pytest

from plural.host.config import HostSettings
from plural.host.takeover import Takeover
from plural.protocol.models import Span, SpanKind
from plural.storage.handover import (
    NOT_HANDED_OVER,
    HandoverError,
    HandoverManifest,
    RepoNote,
    Unpacked,
    discard,
    pack,
    unpack,
)
from plural.storage.sessions import session_path

NOW = datetime(2026, 11, 26, tzinfo=UTC)
ROOM = "r_handover1"


def manifest(**over: object) -> HandoverManifest:
    fields: dict[str, object] = {
        "room": ROOM,
        "last_seq": 3,
        "host_key": "key-a",
        "host_name": "Bob",
        "former_host_id": "p_bob",
        "successor_id": "p_alia",
        "successor_name": "Alia",
        "created_at": NOW,
        "database_sha256": "",
        "repo": RepoNote(repo_id="github.com/acme/app", branch="main", head="abc1234", dirty=0),
    }
    return HandoverManifest(**{**fields, **over})  # type: ignore[arg-type]


def arrive(data: Path, blob: bytes, *, room: str = ROOM, own_key: str = "key-b") -> Unpacked:
    return unpack(data, blob, room=room, own_key=own_key)


def events_in(path: Path) -> list[str]:
    db = sqlite3.connect(path)
    try:
        return [row[0] for row in db.execute("SELECT payload FROM events ORDER BY seq")]
    finally:
        db.close()


def make_session(data: Path, room: str = ROOM) -> None:
    path = session_path(data, room)
    path.parent.mkdir(parents=True)
    db = sqlite3.connect(path)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("CREATE TABLE events (seq INTEGER PRIMARY KEY, type TEXT, payload TEXT)")
    db.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
    db.executemany(
        "INSERT INTO events (type, payload) VALUES ('note', ?)", [("one",), ("two",), ("three",)]
    )
    db.executemany(
        "INSERT INTO meta VALUES (?, ?)",
        [
            ("room_link", "secret-code"),
            ("workspace", "/home/bob/app"),
            ("host_name", "Bob"),
            ("watching_link", "code 2026-11-27T00:00:00+00:00"),
            ("hub_account", "a_bob bob@example.com"),
        ],
    )
    db.commit()
    attached = data / "attachments" / room
    attached.mkdir(parents=True)
    (attached / "a1.txt").write_text("a file someone attached")
    # The connection stays open and the log is mid-WAL, as it is on a running host.
    make_session.open = db  # type: ignore[attr-defined]


def test_a_session_travels_with_its_log_its_files_and_its_link(tmp_path: Path) -> None:
    old, new = tmp_path / "old", tmp_path / "new"
    make_session(old)
    arrived = arrive(new, pack(old, manifest())).manifest
    assert arrived.room == ROOM
    assert arrived.repo.head == "abc1234"
    db = sqlite3.connect(session_path(new, ROOM))
    assert [row[0] for row in db.execute("SELECT payload FROM events ORDER BY seq")] == [
        "one",
        "two",
        "three",
    ]
    meta = dict(db.execute("SELECT key, value FROM meta").fetchall())
    # The room link goes along, so the invite everyone holds still works; the old folder and the
    # link to watch do not.
    assert meta == {"room_link": "secret-code"}
    assert (new / "attachments" / ROOM / "a1.txt").read_text() == "a file someone attached"


def test_what_names_the_old_host_s_computer_and_account_does_not_leave_it(tmp_path: Path) -> None:
    make_session(tmp_path)
    with tarfile.open(fileobj=io.BytesIO(pack(tmp_path, manifest()))) as archive:
        database = archive.extractfile("session.db")
        assert database is not None
        sent = database.read()
    assert b"secret-code" in sent
    assert b"bob@example.com" not in sent
    assert b"/home/bob/app" not in sent


def test_a_private_message_travels_only_to_someone_who_was_in_it(tmp_path: Path) -> None:
    """The seat has moved once already, so `p_host` in the first message is the person who is
    `p_bob` now: they take it back and keep their own words, and nobody else's."""
    old, new = tmp_path / "old", tmp_path / "new"
    make_session(old)

    def said(author: str, to: str, text: str) -> tuple[str, str]:
        return "chat.posted", json.dumps({"author_id": author, "to": to, "text": text})

    moved = {"former_host_id": "p_bob", "participant_id": "p_alia"}
    db: sqlite3.Connection = make_session.open  # type: ignore[attr-defined]
    db.executemany(
        "INSERT INTO events (type, payload) VALUES (?, ?)",
        [
            said("p_host", "p_cleo", "bob to cleo, while bob hosted"),
            said("p_alia", "p_cleo", "alia to cleo, as a guest"),
            ("host.handed_over", json.dumps(moved)),
            said("p_host", "p_cleo", "alia to cleo, as the host"),
            said("p_cleo", "p_bob", "cleo to bob"),
        ],
    )
    db.commit()

    arrive(new, pack(old, manifest(successor_id="p_bob")))

    path = session_path(new, ROOM)
    texts = [json.loads(p)["text"] for p in events_in(path)[3:] if "text" in p]
    assert texts == [
        "bob to cleo, while bob hosted",
        NOT_HANDED_OVER,
        NOT_HANDED_OVER,
        "cleo to bob",
    ]
    # Not in the file's free space either.
    assert b"alia to cleo" not in path.read_bytes()


def test_what_the_old_hosts_model_was_sent_stays_behind(tmp_path: Path) -> None:
    old, new = tmp_path / "old", tmp_path / "new"
    make_session(old)
    db: sqlite3.Connection = make_session.open  # type: ignore[attr-defined]
    db.execute("CREATE TABLE spans (id TEXT PRIMARY KEY, payload TEXT)")
    kinds = (SpanKind.LLM, SpanKind.TOOL)
    spans = [
        Span(id=kind, kind=kind, name="x", started_ms=1, input=f"{kind} in", output=f"{kind} out")
        for kind in kinds
    ]
    db.executemany(
        "INSERT INTO spans VALUES (?, ?)", [(span.id, span.model_dump_json()) for span in spans]
    )
    db.commit()

    arrive(new, pack(old, manifest()))

    path = session_path(new, ROOM)
    rows = sqlite3.connect(path).execute("SELECT payload FROM spans ORDER BY id").fetchall()
    arrived = [Span.model_validate_json(payload) for (payload,) in rows]
    assert [(span.input, span.output) for span in arrived] == [
        ("", "llm out"),
        ("tool in", "tool out"),
    ]
    # Not in the file's free space either.
    assert b"llm in" not in path.read_bytes()


def computer_with_an_older_copy(tmp_path: Path) -> tuple[Path, bytes]:
    """The pack of a session for a computer that holds an earlier one under the same id."""
    old, new = tmp_path / "old", tmp_path / "new"
    make_session(old)
    blob = pack(old, manifest())
    arrive(new, blob)
    db = sqlite3.connect(session_path(new, ROOM))
    db.execute("DELETE FROM events WHERE seq > 1")
    db.commit()
    db.close()
    return new, blob


def test_a_computer_that_had_the_session_takes_it_again_and_keeps_the_old_copy(
    tmp_path: Path,
) -> None:
    new, blob = computer_with_an_older_copy(tmp_path)
    unpacked = arrive(new, blob)
    assert events_in(session_path(new, ROOM)) == ["one", "two", "three"]
    assert unpacked.kept is not None
    assert events_in(unpacked.kept) == ["one"]


def test_a_takeover_that_does_not_finish_leaves_the_computer_as_it_was(tmp_path: Path) -> None:
    new, blob = computer_with_an_older_copy(tmp_path)
    attached = [path.name for path in (new / "attachments" / ROOM).iterdir()]
    assert attached
    discard(new, arrive(new, blob))
    assert [path.name for path in (new / "attachments" / ROOM).iterdir()] == attached
    assert events_in(session_path(new, ROOM)) == ["one"]
    assert [path.name for path in session_path(new, ROOM).parent.glob("*.db*")] == [f"{ROOM}.db"]

    fresh = tmp_path / "fresh"
    # All that is left of an earlier takeover, which stopped half way.
    older = session_path(fresh, ROOM).with_name(f"{ROOM}.db.before-takeover-1")
    older.parent.mkdir(parents=True)
    older.write_bytes(b"older")
    discard(fresh, arrive(fresh, blob))
    assert older.read_bytes() == b"older"
    assert not session_path(fresh, ROOM).exists()
    assert not (fresh / "attachments" / ROOM).exists()


@pytest.mark.parametrize(
    ("over", "message"),
    [({"room": "r_someother"}, "another room"), ({"own_key": "key-a"}, "data folder")],
)
def test_a_session_that_must_not_be_replaced_is_left_alone(
    tmp_path: Path, over: dict[str, str], message: str
) -> None:
    new, blob = computer_with_an_older_copy(tmp_path)
    with pytest.raises(HandoverError, match=message):
        arrive(new, blob, **over)
    assert events_in(session_path(new, ROOM)) == ["one"]


def test_a_log_that_changed_on_the_way_is_refused(tmp_path: Path) -> None:
    old = tmp_path / "old"
    make_session(old)
    blob = pack(old, manifest())
    out = io.BytesIO()
    with (
        tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as source,
        tarfile.open(fileobj=out, mode="w:gz") as bent,
    ):
        for member in source:
            data = source.extractfile(member)
            body = data.read() if data else b""
            if member.name == "session.db":
                body = body[:-1] + bytes([body[-1] ^ 1])
            member.size = len(body)
            bent.addfile(member, io.BytesIO(body))
    with pytest.raises(HandoverError, match="intact"):
        arrive(tmp_path / "new", out.getvalue())


@pytest.mark.parametrize("name", ["../escape", "/etc/passwd", "attachments/../../x", "other.txt"])
def test_a_pack_that_reaches_outside_its_folder_is_refused(tmp_path: Path, name: str) -> None:
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as bad:
        info = tarfile.TarInfo(name)
        info.size = 1
        bad.addfile(info, io.BytesIO(b"x"))
    with pytest.raises(HandoverError):
        arrive(tmp_path / "new", out.getvalue())
    assert not (tmp_path / "escape").exists()


def test_a_blob_that_is_not_a_tarball_is_refused(tmp_path: Path) -> None:
    with pytest.raises(HandoverError):
        arrive(tmp_path / "new", b"not a tarball")


def test_packing_a_session_that_is_not_there_says_so(tmp_path: Path) -> None:
    with pytest.raises(HandoverError, match="no session"):
        pack(tmp_path, manifest())


def committed_folder(tmp_path: Path) -> Path:
    folder = tmp_path / "ws"
    folder.mkdir()
    git = ["git", "-C", str(folder), "-c", "user.name=t", "-c", "user.email=t@t"]
    subprocess.run([*git, "init", "-q"], check=True)
    (folder / "a.txt").write_text("a")
    subprocess.run([*git, "add", "."], check=True)
    subprocess.run([*git, "commit", "-q", "-m", "one"], check=True)
    return folder


async def test_a_takeover_tells_how_the_new_folder_differs_from_the_old_one(tmp_path: Path) -> None:
    folder = committed_folder(tmp_path)
    takeover = Takeover(
        "ws://127.0.0.1:1/r_x?token=t", HostSettings(workspace=folder, data_dir=tmp_path / "d")
    )
    elsewhere = manifest(repo=RepoNote(repo_id="github.com/acme/app", head="abc1234", dirty=2))
    notes = await takeover.compare(elsewhere)
    # This folder has no remote, so it is not the same repository as the one the session was in.
    assert any("github.com/acme/app" in note for note in notes)
    assert any("2 uncommitted" in note for note in notes)
    assert await takeover.compare(manifest(repo=RepoNote())) == []
