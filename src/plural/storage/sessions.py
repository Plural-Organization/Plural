import re
import shutil
import sqlite3
from contextlib import suppress
from datetime import datetime
from pathlib import Path
from typing import Final

from pydantic import BaseModel, ConfigDict

from plural.storage.checkpoints import drop_checkpoints
from plural.storage.session_lock import SessionLock

ROOM_ID: Final = re.compile(r"^r_[0-9A-Za-z_-]{4,64}$")
TITLE_CHARS: Final = 80
# How much of the first prompt is told beside the title, which is often shorter.
ASKED_CHARS: Final = 2000
# The name the agent gave the session; a title a person chose wins over it.
NAME: Final = "name"
# The title of a session nobody has prompted or named.
UNTITLED: Final = "(no prompt yet)"
# The hub channel a host remembers sharing a session in; empty or absent: the session is private.
HUB_CHANNEL: Final = "hub_channel"
# Beside the channel: the account that showed the session there, by id and address.
HUB_ACCOUNT: Final = "hub_account"
# The organization a private session was started in, kept on this computer: the hub never hears it.
ORGANIZATION: Final = "organization"
# Whether the session was last on the relay, "on" or "off", so it comes back the way it was.
RELAY: Final = "relay"
# "1" when the session was started to stay on this computer: it never goes on the relay again.
KEPT_HERE: Final = "kept_here"
# The link anyone may watch with: "<code> <expiry>", or empty once withdrawn.
WATCHING: Final = "watching_link"
# What follows the name of an older copy of a session, set aside by a takeover of its room.
KEPT: Final = ".before-takeover-"


class SessionInfo(BaseModel):
    model_config = ConfigDict(frozen=True)

    room: str
    title: str
    # The first prompt in one line, cut only when very long; empty before there is one.
    asked: str = ""
    # A person or the agent named it, so the title is not just the first prompt.
    named: bool = False
    # A person chose the title.
    titled: bool = False
    workspace: str | None
    host_name: str | None
    created_at: datetime
    updated_at: datetime
    prompts: int
    people: int
    # The session this one was forked from, when it is a fork.
    forked_from: str | None = None
    # The prompt of that session the fork was cut before, when it was cut before one.
    forked_before: str | None = None
    # Shown in a hub channel, as far as its host knows.
    shared: bool = False
    # Open to people on other computers when it last ran.
    open: bool = False
    organization: str | None = None
    # Started to stay on this computer (`--local`).
    local: bool = False
    # What the session takes on disk: its database and the write-ahead log beside it.
    bytes: int = 0


def sessions_dir(data_dir: Path) -> Path:
    return data_dir.expanduser() / "sessions"


def session_path(data_dir: Path, room: str) -> Path:
    if ROOM_ID.fullmatch(room) is None:
        raise ValueError(f"{room!r} is not a session id")
    return sessions_dir(data_dir) / f"{room}.db"


# The note an imported session's first prompt starts with (storage.imports): not what was asked.
_CONTINUED: Final = re.compile(r"^\[Continued from [^\]\n]*\]\s*")
# A prompt links to a file of a channel (ADR 0062); a title has only its name.
_FILE_LINK: Final = re.compile(r"\[([^\]\n]+)\]\(plural-attachment:[\w-]+\)")


def _one_line(text: str) -> str:
    # A prompt that opens with a quote is named by its own first line.
    lines = [entry.strip() for entry in text.splitlines() if entry.strip()]
    line = next((entry for entry in lines if not entry.startswith(">")), lines[0] if lines else "")
    line = _FILE_LINK.sub(r"\1", line.lstrip("> ").strip())
    return _clipped(line, TITLE_CHARS)


def _clipped(line: str, limit: int) -> str:
    return line if len(line) <= limit else f"{line[: limit - 1]}…"


def _scalar(db: sqlite3.Connection, query: str, *arguments: object) -> object:
    row = db.execute(query, arguments).fetchone()
    return row[0] if row else None


def _disk_size(path: Path) -> int:
    total = 0
    for suffix in ("", "-wal"):
        with suppress(OSError):
            total += path.with_name(path.name + suffix).stat().st_size
    return total


def read_session(path: Path) -> SessionInfo | None:
    try:
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    except sqlite3.Error:
        return None
    try:
        meta = dict(db.execute("SELECT key, value FROM meta").fetchall())
        first = _scalar(db, "SELECT ts FROM events ORDER BY seq LIMIT 1")
        last = _scalar(db, "SELECT ts FROM events ORDER BY seq DESC LIMIT 1")
        if not isinstance(first, str) or not isinstance(last, str):
            return None
        prompt = _scalar(
            db,
            # What was typed, when the text also carries a skill's instructions.
            "SELECT COALESCE(json_extract(payload, '$.display'), json_extract(payload, '$.text')) "
            "FROM events "
            "WHERE type = 'prompt.accepted' ORDER BY seq LIMIT 1",
        )
        prompts = _scalar(db, "SELECT COUNT(*) FROM events WHERE type = 'prompt.accepted'")
        people = _scalar(
            db,
            "SELECT COUNT(DISTINCT json_extract(payload, '$.participant.id')) FROM events "
            "WHERE type = 'participant.joined'",
        )
        said = _CONTINUED.sub("", prompt) if isinstance(prompt, str) else ""
        name = meta.get("title") or meta.get(NAME)
        return SessionInfo(
            room=path.stem,
            title=name or _one_line(said) or UNTITLED,
            asked=_clipped(" ".join(_FILE_LINK.sub(r"\1", said).split()), ASKED_CHARS),
            named=bool(name),
            titled=bool(meta.get("title")),
            workspace=meta.get("workspace"),
            host_name=meta.get("host_name"),
            created_at=datetime.fromisoformat(meta.get("created_at") or first),
            updated_at=datetime.fromisoformat(last),
            prompts=int(prompts) if isinstance(prompts, int) else 0,
            people=int(people) if isinstance(people, int) else 0,
            forked_from=meta.get("forked_from") or None,
            forked_before=meta.get("forked_before") or None,
            shared=bool(meta.get(HUB_CHANNEL)),
            # A session from before this was kept was always on the relay: others may have its link.
            open=meta[RELAY] == "on"
            if RELAY in meta
            else isinstance(people, int) and people > 1 and "forked_from" not in meta,
            organization=meta.get(ORGANIZATION) or None,
            local=meta.get(KEPT_HERE) == "1",
            bytes=_disk_size(path),
        )
    except (sqlite3.Error, ValueError):
        return None
    finally:
        db.close()


def list_sessions(data_dir: Path, *, workspace: Path | None = None) -> list[SessionInfo]:
    folder = sessions_dir(data_dir)
    if not folder.is_dir():
        return []
    found = [info for path in folder.glob("r_*.db") if (info := read_session(path)) is not None]
    if workspace is not None:
        wanted = str(workspace.expanduser().resolve())
        found = [info for info in found if info.workspace == wanted]
    return sorted(found, key=lambda info: info.updated_at, reverse=True)


def hub_channel(data_dir: Path, room: str) -> str | None:
    """The hub channel the session's host last shared it in; None for a private or missing one."""
    path = session_path(data_dir, room)
    if not path.exists():
        return None
    try:
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    except sqlite3.Error:
        return None
    try:
        value = _scalar(db, "SELECT value FROM meta WHERE key = ?", HUB_CHANNEL)
    except sqlite3.Error:
        return None
    finally:
        db.close()
    return value if isinstance(value, str) and value else None


def check_free(data_dir: Path, room: str) -> None:
    """Raises `SessionBusy` while a host serves the session, so nothing is done to it half way."""
    path = session_path(data_dir, room)
    if path.exists():
        SessionLock.take(path).release()


def delete_session(data_dir: Path, room: str) -> bool:
    """Removes a saved session and all that is kept by its id: older copies, the files people
    attached, its team's skills, the requests written down for it. Raises `SessionBusy` while a
    host serves it."""
    removed = remove_history(data_dir, room)
    for older in sessions_dir(data_dir).glob(f"{room}.db{KEPT}*"):
        older.unlink(missing_ok=True)
    for kept in ("attachments", "team-skills", "logs/requests"):
        shutil.rmtree(data_dir.expanduser() / kept / room, ignore_errors=True)
    return removed


def remove_history(data_dir: Path, room: str) -> bool:
    """Removes a session's log and its undo files only, for one that another log takes the place
    of. Raises `SessionBusy` while a host serves it."""
    path = session_path(data_dir, room)
    lock = SessionLock.take(path)
    try:
        removed = False
        for suffix in ("", "-wal", "-shm"):
            target = path.with_name(path.name + suffix)
            if target.exists():
                target.unlink()
                removed = True
    finally:
        lock.release()
    with suppress(FileNotFoundError):
        path.with_suffix(".lock").unlink()
    drop_checkpoints(data_dir, room)
    return removed


# Meta a fork leaves behind: its own links, title, start and origin are its own, so a fork of a
# fork names the session it came from. A fork of a shared room starts private (ADR 0023).
_NOT_FORKED: Final = (
    "room_link",
    WATCHING,
    "title",
    "created_at",
    "forked_from",
    "forked_before",
    HUB_CHANNEL,
    HUB_ACCOUNT,
    RELAY,
)


def fork_session(
    data_dir: Path,
    room: str,
    new_room: str,
    *,
    before_seq: int | None = None,
    before_prompt_id: str | None = None,
    title: str | None = None,
    now: datetime,
) -> Path:
    """Copy session `room` into a new session `new_room`: its whole history, or only what came
    before event `before_seq`. The copy gets its own room link, title and start time, and
    remembers which session it came from and the prompt it was cut before, `before_prompt_id`,
    so the forks cut at one prompt can be listed as its versions. The original is left as it
    is."""
    # The source is a session this machine already keeps, under whatever id it was given.
    source = sessions_dir(data_dir) / f"{Path(room).name}.db"
    target = session_path(data_dir, new_room)
    if not source.exists():
        raise ValueError(f"there is no session {room}")
    if target.exists():
        raise ValueError(f"session {new_room} already exists")
    reader = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    writer = sqlite3.connect(target)
    try:
        # The backup API copies a database another connection may be writing to.
        reader.backup(writer)
        if before_seq is not None:
            cut = _scalar(writer, "SELECT ts FROM events WHERE seq = ?", before_seq)
            writer.execute("DELETE FROM events WHERE seq >= ?", (before_seq,))
            writer.execute("DELETE FROM snapshots WHERE seq >= ?", (before_seq,))
            if not _scalar(writer, "SELECT 1 FROM events WHERE type = 'prompt.accepted' LIMIT 1"):
                # Cut before its first prompt, it is named by the one that comes instead.
                writer.execute("DELETE FROM meta WHERE key = ?", (NAME,))
            if isinstance(cut, str):
                # The trace of what ran from the cut on goes with it.
                since = int(datetime.fromisoformat(cut).timestamp() * 1000)
                # A session written before traces were kept has no spans table yet.
                with suppress(sqlite3.OperationalError):
                    writer.execute("DELETE FROM spans WHERE started_ms >= ?", (since,))
        writer.executemany("DELETE FROM meta WHERE key = ?", [(key,) for key in _NOT_FORKED])
        writer.executemany(
            "INSERT INTO meta (key, value) VALUES (?, ?)",
            [
                ("forked_from", room),
                ("created_at", now.isoformat()),
                *([("forked_before", before_prompt_id)] if before_prompt_id else []),
                *([("title", title[:TITLE_CHARS])] if title else []),
            ],
        )
        writer.commit()
    except sqlite3.Error:
        writer.close()
        delete_session(data_dir, new_room)
        raise
    finally:
        reader.close()
    writer.close()
    # Files people attached are kept beside the session, and the copied history refers to them.
    attachments = data_dir.expanduser() / "attachments"
    if (attachments / Path(room).name).is_dir():
        shutil.copytree(attachments / Path(room).name, attachments / new_room)
    return target


def prompt_seq(data_dir: Path, room: str, prompt_id: str) -> int | None:
    """Where prompt `prompt_id` was accepted in session `room`, for a fork before it."""
    db = sqlite3.connect(f"file:{session_path(data_dir, room)}?mode=ro", uri=True)
    try:
        seq = _scalar(
            db,
            "SELECT seq FROM events WHERE type = 'prompt.accepted' "
            "AND json_extract(payload, '$.prompt_id') = ?",
            prompt_id,
        )
    finally:
        db.close()
    return seq if isinstance(seq, int) else None
