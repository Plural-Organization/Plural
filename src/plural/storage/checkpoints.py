"""The files a session's agent changed, as they were before each change (ADR 0050).

Kept beside the session on the host's computer only: contents by their hash, and a line for each
change that says after which prompt it was made."""

import hashlib
import json
import os
import shutil
from collections.abc import Collection, Mapping
from dataclasses import asdict, dataclass
from itertools import pairwise
from pathlib import Path
from typing import Final, Self

import structlog

log = structlog.get_logger(__name__)

# A larger file is noted and not kept: it cannot be put back.
MAX_FILE_BYTES: Final = 5_000_000
# For how many prompts back files can be put back; older ones go when the session is opened.
PROMPTS_KEPT: Final = 100


@dataclass(frozen=True, slots=True)
class Change:
    prompt_id: str
    path: str
    # The hash of the contents; None for no file.
    before: str | None
    after: str | None
    # The permission bits of a file that undo removed, to bring it back with.
    mode: int | None = None


@dataclass(frozen=True, slots=True)
class PutBack:
    """One file to put back: what it should hold now, and what it goes back to."""

    path: Path
    expected: str | None
    target: str | None
    # False when someone else changed it in between: what they did is in every version since, and
    # would be lost. Unless they had put back `target` themselves.
    alone: bool
    # For a file to be made again.
    mode: int | None


def digest(data: bytes | None) -> str | None:
    return None if data is None else hashlib.sha256(data).hexdigest()


def checkpoints_dir(data_dir: Path, room: str) -> Path:
    return data_dir / "checkpoints" / room


def drop_checkpoints(data_dir: Path, room: str) -> None:
    shutil.rmtree(checkpoints_dir(data_dir, room), ignore_errors=True)


class Checkpoints:
    """Every call works on the disk: from a thread, one at a time."""

    def __init__(self, folder: Path) -> None:
        self._folder = folder
        self._changes: list[Change] = []
        # The last prompt of which it is not known what was changed: nothing goes back past it.
        self.gone: str | None = None
        # Lines the disk refused; they go with the next one.
        self._unwritten = b""

    @classmethod
    def open(cls, folder: Path, last: str | None = None) -> Self:
        """`last` is the prompt the agent was last given. A folder that is not there yet knows
        nothing of what was changed up to it: in a branch, or a session of an older version."""
        kept = cls(folder)
        try:
            lines = (folder / "changes.jsonl").read_bytes().split(b"\n")
        except OSError:
            kept.gone = last
            kept._write(b"" if last is None else _line({"gone": last}))
            return kept
        for line in lines:
            try:
                found = json.loads(line)
                if "gone" in found:
                    kept.gone = str(found["gone"])
                    kept._changes.clear()
                else:
                    kept._changes.append(Change(**found))
            except (ValueError, TypeError):
                continue  # A line cut short when the computer went down.
        try:
            kept._prune()
        except OSError as error:
            log.warning("undo.not_pruned", error=str(error))
        return kept

    def _prune(self) -> None:
        prompts = list(dict.fromkeys(change.prompt_id for change in self._changes))
        if len(prompts) <= PROMPTS_KEPT:
            return
        recent, gone = set(prompts[-PROMPTS_KEPT:]), prompts[-PROMPTS_KEPT - 1]
        changes = [change for change in self._changes if change.prompt_id in recent]
        fresh = self._folder / "changes.jsonl.new"
        fresh.write_bytes(b"".join([_line({"gone": gone}), *map(_change_line, changes)]))
        fresh.replace(self._folder / "changes.jsonl")
        self._changes, self.gone = changes, gone
        used = {sha for change in changes for sha in (change.before, change.after)}
        contents = self._folder / "contents"
        for blob in contents.iterdir() if contents.exists() else ():
            if blob.name not in used:
                blob.unlink(missing_ok=True)

    def changed(self, prompt_id: str, path: Path) -> bool:
        """Whether a change of this file is noted for this prompt already. What it held between
        two of them is nothing to go back to, so it is not kept."""
        return any(
            change.prompt_id == prompt_id and change.path == str(path) for change in self._changes
        )

    def store(self, data: bytes) -> bool:
        """Keeps what a file holds before it is written. False for contents too large to keep."""
        if len(data) > MAX_FILE_BYTES:
            return False
        sha = hashlib.sha256(data).hexdigest()
        contents = self._folder / "contents"
        contents.mkdir(parents=True, exist_ok=True, mode=0o700)
        if self.contents(sha) is None:
            fresh = contents / f"{sha}.new"
            private = os.open(fresh, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(private, "wb") as file:
                file.write(data)
            fresh.replace(contents / sha)
        return True

    def note(
        self,
        prompt_id: str,
        path: Path,
        before: bytes | None,
        after: bytes | None,
        mode: int | None = None,
    ) -> None:
        """Notes a change that was made."""
        change = Change(prompt_id, str(path), digest(before), digest(after), mode)
        self._changes.append(change)
        self._write(_change_line(change))

    def _write(self, line: bytes) -> None:
        self._unwritten += line
        try:
            self._folder.mkdir(parents=True, exist_ok=True)
            with (self._folder / "changes.jsonl").open("ab") as file:
                file.write(self._unwritten)
        except OSError as error:
            log.warning("undo.not_noted", error=str(error))
        else:
            self._unwritten = b""

    def contents(self, sha: str) -> bytes | None:
        """None too for contents that are no longer what was kept: cut when the computer went
        down."""
        try:
            data = (self._folder / "contents" / sha).read_bytes()
        except FileNotFoundError:
            return None
        return data if digest(data) == sha else None

    def back_before(self, prompts: Collection[str]) -> list[PutBack]:
        """What brings the files back to before the first change made after any of `prompts`."""
        since: dict[str, list[Change]] = {}
        for change in self._changes:
            if change.path in since or change.prompt_id in prompts:
                since.setdefault(change.path, []).append(change)
        return [
            PutBack(
                Path(path),
                expected=changes[-1].after,
                target=changes[0].before,
                alone=_left_by_others(changes) == changes[0].before,
                mode=changes[-1].mode,
            )
            for path, changes in since.items()
        ]


def _left_by_others(changes: list[Change]) -> str | None:
    """What the file held when the agent last found it changed by someone else, or at first."""
    found = changes[0].before
    for previous, change in pairwise(changes):
        if change.before != previous.after:
            found = change.before
    return found


def _change_line(change: Change) -> bytes:
    return _line(asdict(change))


def _line(entry: Mapping[str, object]) -> bytes:
    # A line of its own also after one that was cut short.
    return b"\n" + json.dumps(entry).encode() + b"\n"
