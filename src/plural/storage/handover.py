"""The session of a host that hands its room over, packed to travel and unpacked on the new host.

One gzip tarball: `manifest.json`, `session.db` (a consistent copy of the event log) and
`attachments/` (the files people attached). It is sealed to the successor before it leaves the old
host (`plural.security.seal`), so what carries it cannot read it."""

import hashlib
import io
import json
import shutil
import sqlite3
import tarfile
import tempfile
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from time import time_ns
from typing import Final

from pydantic import BaseModel, ConfigDict, ValidationError

from plural.protocol.models import HOST_PARTICIPANT_ID, SpanKind
from plural.storage.sessions import (
    HUB_ACCOUNT,
    KEPT,
    ROOM_ID,
    WATCHING,
    remove_history,
    session_path,
)

MANIFEST: Final = "manifest.json"
DATABASE: Final = "session.db"
ATTACHMENTS: Final = "attachments"
# A transfer larger than this is a mistake or an attack, not a conversation.
MAX_UNPACKED_BYTES: Final = 2 * 1024 * 1024 * 1024
_DATABASE_FILES: Final = ("", "-wal", "-shm")
# Meta the new host starts its own: its link base, title and start are carried. Its folder, the
# link the old host let anyone watch with and the account they shared it from are not.
_DROPPED_META: Final = ("workspace", "host_name", WATCHING, HUB_ACCOUNT)
NOT_HANDED_OVER: Final = "(a private message, not handed over to the new host)"


class HandoverError(Exception):
    pass


class RepoNote(BaseModel):
    """Where the old host's code was, so the new host can tell whether its own folder matches."""

    model_config = ConfigDict(frozen=True)

    repo_id: str | None = None
    branch: str | None = None
    head: str | None = None
    dirty: int | None = None


class HandoverManifest(BaseModel):
    model_config = ConfigDict(frozen=True)

    room: str
    last_seq: int
    # The old host's public key, which the new host trusts for the tokens that key signed.
    host_key: str
    host_name: str
    # The participant id the old host has from now on; its old one, `p_host`, is the new host's.
    former_host_id: str
    # The participant taking the seat: its id in the room, and the name it goes by.
    successor_id: str
    successor_name: str
    created_at: datetime
    database_sha256: str
    repo: RepoNote = RepoNote()


def pack(data_dir: Path, manifest: HandoverManifest) -> bytes:
    """The session, as it is on disk now, in one blob. Run it where the event store is idle."""
    source = session_path(data_dir, manifest.room)
    if not source.exists():
        raise HandoverError(f"there is no session {manifest.room}")
    with tempfile.TemporaryDirectory(prefix="plural-handover-") as scratch:
        copy = Path(scratch) / DATABASE
        reader = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
        writer = sqlite3.connect(copy)
        try:
            # The backup API copies a database another connection is writing to, WAL and all.
            reader.backup(writer)
            _blank_others_private_chat(writer, manifest.successor_id)
            _blank_model_input(writer)
            _forget_the_old_machine(writer)
            # The old text would otherwise stay in the file's free space.
            writer.execute("VACUUM")
        finally:
            writer.close()
            reader.close()
        measured = manifest.model_copy(update={"database_sha256": _sha256(copy)})
        out = io.BytesIO()
        with tarfile.open(fileobj=out, mode="w:gz") as archive:
            body = measured.model_dump_json().encode()
            info = tarfile.TarInfo(MANIFEST)
            info.size = len(body)
            archive.addfile(info, io.BytesIO(body))
            archive.add(copy, arcname=DATABASE)
            attached = data_dir.expanduser() / ATTACHMENTS / manifest.room
            if attached.is_dir():
                for path in sorted(attached.iterdir()):
                    if path.is_file():
                        archive.add(path, arcname=f"{ATTACHMENTS}/{path.name}")
    return out.getvalue()


def _blank_others_private_chat(db: sqlite3.Connection, successor_id: str) -> None:
    """The pack lands on the successor's disk, so a private message they were neither side of
    travels without its text."""
    me, blanked = successor_id, list[tuple[str, int]]()
    rows = db.execute(
        "SELECT seq, type, payload FROM events "
        "WHERE type IN ('chat.posted', 'host.handed_over') ORDER BY seq DESC"
    )
    for seq, kind, payload in rows.fetchall():
        body = json.loads(payload)
        if kind == "host.handed_over":
            # Read backwards: before this move the same person had another id.
            if me == body["former_host_id"]:
                me = HOST_PARTICIPANT_ID
            elif me == HOST_PARTICIPANT_ID:
                me = body["participant_id"]
        elif body.get("to") is not None and me not in (body["author_id"], body["to"]):
            blanked.append((json.dumps({**body, "text": NOT_HANDED_OVER}), seq))
    db.executemany("UPDATE events SET payload = ? WHERE seq = ?", blanked)
    db.commit()


def _blank_model_input(db: sqlite3.Connection) -> None:
    """What a model was sent holds the old host's system prompt and notes, which nobody else in
    the room sees in a trace."""
    # A session written before traces were kept has no spans table yet.
    if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'spans'").fetchone() is None:
        return
    db.execute(
        "UPDATE spans SET payload = json_set(payload, '$.input', '') "
        "WHERE json_extract(payload, '$.kind') = ?",
        (SpanKind.LLM,),
    )
    db.commit()


@dataclass(frozen=True, slots=True)
class Unpacked:
    manifest: HandoverManifest
    # The session this computer had under the same id, set aside; None when it had none.
    kept: Path | None = None


def unpack(data_dir: Path, blob: bytes, *, room: str, own_key: str) -> Unpacked:
    """Puts a packed session where this host keeps its sessions.

    A computer that hosted the room before, or tried to take it over, has a session under that id:
    it is set aside, and `discard` puts it back if the takeover does not finish."""
    with tempfile.TemporaryDirectory(prefix="plural-handover-") as scratch:
        root = Path(scratch)
        total = 0
        try:
            with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as archive:
                for member in archive:
                    _check(member)
                    total += member.size
                    if total > MAX_UNPACKED_BYTES:
                        raise HandoverError("the transfer is too large")
                    archive.extract(member, root, filter="data")
        except (tarfile.TarError, OSError) as error:
            raise HandoverError(f"the transfer is not a session: {error}") from error
        try:
            manifest = HandoverManifest.model_validate_json((root / MANIFEST).read_bytes())
        except (OSError, ValidationError) as error:
            raise HandoverError("the transfer has no usable manifest") from error
        if ROOM_ID.fullmatch(manifest.room) is None:
            raise HandoverError("the transfer names a session id that is not one")
        if manifest.room != room:
            raise HandoverError("the session that arrived is for another room")
        if manifest.host_key == own_key:
            # Moving the session aside here would pull it from under the host that is serving it.
            raise HandoverError("the old host uses this computer's key and data folder")
        database = root / DATABASE
        if not database.exists() or _sha256(database) != manifest.database_sha256:
            raise HandoverError("the event log did not arrive intact")
        target = session_path(data_dir, manifest.room)
        target.parent.mkdir(parents=True, exist_ok=True)
        kept = _set_aside(target)
        try:
            shutil.move(database, target)
            with closing(sqlite3.connect(target)) as db:
                _forget_the_old_machine(db)  # a host from before 0.4.15 sends it along
            attached = root / ATTACHMENTS
            if attached.is_dir():
                shutil.copytree(
                    attached,
                    data_dir.expanduser() / ATTACHMENTS / manifest.room,
                    dirs_exist_ok=True,
                )
        except BaseException:
            discard(data_dir, Unpacked(manifest, kept))
            raise
    return Unpacked(manifest, kept)


def discard(data_dir: Path, unpacked: Unpacked) -> None:
    """Takes back an `unpack`: removes what arrived and restores what was there."""
    room = unpacked.manifest.room
    # Not the whole session: older copies set aside here are the person's, and what is put back
    # refers to its files.
    remove_history(data_dir, room)
    if unpacked.kept is None:
        shutil.rmtree(data_dir.expanduser() / ATTACHMENTS / room, ignore_errors=True)
    else:
        _rename_database(unpacked.kept, session_path(data_dir, room))


def _set_aside(target: Path) -> Path | None:
    if not target.exists():
        return None
    kept = target.with_name(f"{target.name}{KEPT}{time_ns()}")
    _rename_database(target, kept)
    return kept


def _rename_database(source: Path, target: Path) -> None:
    """Moves a database with its WAL files, which SQLite finds by the database's own name."""
    for suffix in _DATABASE_FILES:
        part = source.with_name(source.name + suffix)
        if part.exists():
            part.replace(target.with_name(target.name + suffix))


def _check(member: tarfile.TarInfo) -> None:
    """Only the three things a pack holds, none of them a link or outside the folder."""
    parts = Path(member.name).parts
    allowed = member.name in {MANIFEST, DATABASE} or (
        len(parts) == 2 and parts[0] == ATTACHMENTS and parts[1] not in {"", ".", ".."}
    )
    if not (member.isfile() or member.isdir()) or Path(member.name).is_absolute() or not allowed:
        raise HandoverError(f"the transfer holds something it should not: {member.name}")


def _forget_the_old_machine(db: sqlite3.Connection) -> None:
    db.executemany("DELETE FROM meta WHERE key = ?", [(key,) for key in _DROPPED_META])
    db.commit()


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def describe(manifest: HandoverManifest) -> str:
    return json.dumps(manifest.model_dump(mode="json"), sort_keys=True)
