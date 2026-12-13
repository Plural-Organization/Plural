"""A file of a session's folder, read for the app to show beside the chat."""

import os
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Final

from plural.security.secrets import is_credential_store, is_denied_path

SHOWN_BYTES: Final = 512 * 1024
MAX_MATCHES: Final = 50
# shortcut: a file past this many others is not found by name, raise it if folders get larger
MAX_WALKED: Final = 200_000
SKIPPED: Final = frozenset({".git", ".hg", ".venv", "node_modules", "__pycache__"})


class NotShown(Exception):
    """Why a file is not shown: `code` is what the app is told."""

    def __init__(self, code: str, message: str, matches: tuple[str, ...] = ()) -> None:
        super().__init__(message)
        self.code = code
        # The files a name could mean, when it is more than one.
        self.matches = matches


@dataclass(frozen=True, slots=True)
class Shown:
    path: str
    text: str
    truncated: bool


def read_in(workspace: Path, asked: str) -> Shown:
    """`asked`, relative to the folder or absolute inside it. Links are followed before the check,
    so one that leads out of the folder is refused like a `..`.

    An agent that works in a folder below names files from there (`go.mod`, `internal/app.go`), so
    a path the folder does not have is looked for below it."""
    if not asked or "\0" in asked:
        raise NotShown("bad_path", "that is not a path")
    root = workspace.resolve()
    target = (root / asked).resolve()
    if not target.is_relative_to(root):
        raise NotShown("outside", "only files of the session's folder are shown")
    if not target.is_file():
        matches = _ending_in(root, PurePosixPath(asked))
        if not matches:
            raise NotShown("no_file", "the folder has no such file")
        if len(matches) > 1:
            names = tuple(match.relative_to(root).as_posix() for match in matches)
            raise NotShown("several_files", "the folder has several files with that name", names)
        target = matches[0]
    if _denied(root, target):
        raise NotShown("protected", "this file is protected and not shown")
    with target.open("rb") as file:
        data = file.read(SHOWN_BYTES + 1)
    if b"\0" in data[:8192]:
        raise NotShown("binary", "this file is not text")
    truncated = len(data) > SHOWN_BYTES
    text = data[:SHOWN_BYTES].decode("utf-8", errors="replace")
    return Shown(path=target.relative_to(root).as_posix(), text=text, truncated=truncated)


def _ending_in(root: Path, asked: PurePosixPath) -> list[Path]:
    """The files below `root` whose path ends in `asked`, the last changed first."""
    if asked.is_absolute() or not asked.parts or ".." in asked.parts:
        return []
    found: list[tuple[float, Path]] = []
    walked = 0
    for current, directories, files in os.walk(root):
        directories[:] = [name for name in directories if name not in SKIPPED]
        walked += len(files)
        if asked.name in files:
            path = Path(current, asked.name)
            # A link is left out: it could lead out of the folder.
            if (
                path.parts[-len(asked.parts) :] == asked.parts
                and not path.is_symlink()
                and not _denied(root, path)
            ):
                found.append((path.stat().st_mtime, path))
        if walked > MAX_WALKED:
            break
    found.sort(key=lambda item: (-item[0], item[1]))
    return [path for _, path in found[:MAX_MATCHES]]


def _denied(root: Path, path: Path) -> bool:
    return is_denied_path(path.relative_to(root)) or is_credential_store(path)
