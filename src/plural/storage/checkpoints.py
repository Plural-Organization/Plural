"""The files a session's agent changed, as they were before each change (ADR 0050).

Kept beside the session on the host's computer only: contents by their hash, and a line for each
change that says after which prompt it was made."""

import hashlib
import json
import os
import shutil
from collections.abc import Collection
from dataclasses import asdict, dataclass
from itertools import pairwise
from pathlib import Path
from typing import Final, Self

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


@dataclass(frozen=True, slots=True)
class PutBack:
    """One file to put back: what it should hold now, and what it goes back to."""

    path: Path
    expected: str | None
    target: str | None
    # False when someone else changed it in between: what they did is in every version since, and
    # would be lost. Unless they had put back `target` themselves.
    alone: bool


def digest(data: bytes | None) -> str | None:
    return None if data is None else hashlib.sha256(data).hexdigest()


def checkpoints_dir(data_dir: Path, room: str) -> Path:
    return data_dir / "checkpoints" / room


def drop_checkpoints(data_dir: Path, room: str) -> None:
    shutil.rmtree(checkpoints_dir(data_dir, room), ignore_errors=True)


class Checkpoints:
    """Every call works on the disk: from a thread, one at a time."""

    def __init__(self, folder: Path, changes: list[Change]) -> None:
        self._folder = folder
        self._changes = changes

    @classmethod
    def open(cls, folder: Path) -> Self:
        changes: list[Change] = []
        try:
            lines = (folder / "changes.jsonl").read_text(encoding="utf-8").splitlines()
        except FileNotFoundError:
            lines = []
        for line in lines:
            try:
                changes.append(Change(**json.loads(line)))
            except (ValueError, TypeError):
                continue  # A line cut short when the computer went down.
        kept = cls(folder, changes)
        kept._prune()
        return kept

    def _prune(self) -> None:
        prompts = list(dict.fromkeys(change.prompt_id for change in self._changes))
        if len(prompts) <= PROMPTS_KEPT:
            return
        recent = set(prompts[-PROMPTS_KEPT:])
        self._changes = [change for change in self._changes if change.prompt_id in recent]
        lines = "".join(_line(change) for change in self._changes)
        fresh = self._folder / "changes.jsonl.new"
        fresh.write_text(lines, encoding="utf-8")
        fresh.replace(self._folder / "changes.jsonl")
        used = {sha for change in self._changes for sha in (change.before, change.after)}
        for blob in (self._folder / "contents").iterdir():
            if blob.name not in used:
                blob.unlink(missing_ok=True)

    def store(self, data: bytes) -> bool:
        """Keeps what a file holds before it is written. False for contents too large to keep."""
        if len(data) > MAX_FILE_BYTES:
            return False
        sha = hashlib.sha256(data).hexdigest()
        contents = self._folder / "contents"
        contents.mkdir(parents=True, exist_ok=True, mode=0o700)
        if not (contents / sha).exists():
            fresh = contents / f"{sha}.new"
            private = os.open(fresh, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(private, "wb") as file:
                file.write(data)
            fresh.replace(contents / sha)
        return True

    def note(self, prompt_id: str, path: Path, before: bytes | None, after: bytes | None) -> None:
        """Notes a change that was made."""
        change = Change(prompt_id, str(path), digest(before), digest(after))
        self._folder.mkdir(parents=True, exist_ok=True)
        with (self._folder / "changes.jsonl").open("a", encoding="utf-8") as file:
            file.write(_line(change))
        self._changes.append(change)

    def contents(self, sha: str) -> bytes | None:
        try:
            return (self._folder / "contents" / sha).read_bytes()
        except FileNotFoundError:
            return None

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


def _line(change: Change) -> str:
    return json.dumps(asdict(change), ensure_ascii=False) + "\n"
