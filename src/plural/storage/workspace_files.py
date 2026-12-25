"""A file of a session's folder, read for the app to show beside the chat, and written back after
its host changed it there. The host may also read a file elsewhere on this computer, which is not
changed from here."""

import hashlib
import os
import threading
import unicodedata
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Final

from plural.agent.sandbox.files import write_file
from plural.security.paths import real_path
from plural.security.secrets import is_credential_store, is_denied_path

SHOWN_BYTES: Final = 512 * 1024
MAX_MATCHES: Final = 50
# shortcut: a file past this many others is not found by name, raise it if folders get larger
MAX_WALKED: Final = 200_000
# shortcut: one for every file, a lock for each if saves ever wait on a slow disk
_saving: Final = threading.Lock()
SKIPPED: Final = frozenset({".git", ".hg", ".venv", "node_modules", "__pycache__"})


class NotShown(Exception):
    """Why a file is not shown: `code` is what the app is told."""

    def __init__(
        self, code: str, message: str, matches: tuple[str, ...] = (), path: str | None = None
    ) -> None:
        super().__init__(message)
        self.code = code
        # Where a file that is not text is, for the app to open it in another program.
        self.path = path
        # The files a name could mean, when it is more than one.
        self.matches = matches


@dataclass(frozen=True, slots=True)
class Shown:
    path: str
    text: str
    truncated: bool
    # What `write_in` is given back to change this very content; None for a file that would lose
    # something on the way, one shown in part or not in UTF-8, and for one outside the folder.
    version: str | None


def read_in(workspace: Path, asked: str) -> Shown:
    """`asked`, relative to the folder, absolute, or from the home folder (`~/`). Links are followed
    before the checks. A file outside the folder is read too, and answered with its whole path: the
    one who asks is the host, on their own computer. What is protected stays so everywhere.

    An agent that works in a folder below names files from there (`go.mod`, `internal/app.go`), so
    a path the folder does not have is looked for below it."""
    root = real_path(workspace)
    target = _named(root, asked)
    if not target.is_file():
        target = _as_on_disk(target)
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
    # A PDF may begin with a long stretch of text.
    if b"\0" in data[:8192] or data.startswith(b"%PDF-"):
        raise NotShown("binary", "this file is not text", path=str(target))
    inside = target.is_relative_to(root)
    truncated = len(data) > SHOWN_BYTES
    version = _version(data) if inside and not truncated else None
    try:
        text = data[:SHOWN_BYTES].decode("utf-8")
    except UnicodeDecodeError:
        text = data[:SHOWN_BYTES].decode("utf-8", errors="replace")
        version = None
    return Shown(
        path=(target.relative_to(root) if inside else target).as_posix(),
        text=text,
        truncated=truncated,
        version=version,
    )


def write_in(workspace: Path, path: str, text: str, version: str) -> str:
    """Puts `text` in a file `read_in` showed, named by the path it answered with. Answers the new
    version. A file that is no longer what `version` says, because the agent or an editor changed
    it meanwhile, is left as it is."""
    root = real_path(workspace)
    target = _inside(root, path)
    if not target.is_file():
        raise NotShown("no_file", "the folder has no such file")
    if _denied(root, target):
        raise NotShown("protected", "this file is protected and not changed")
    data = text.encode()
    # Two that save the same version at once: the second is told.
    with _saving:
        if _version(target.read_bytes()) != version:
            raise NotShown("file_changed", "the file changed after it was opened")
        write_file(target, data)
    return _version(data)


def _named(root: Path, asked: str) -> Path:
    if not asked or "\0" in asked:
        raise NotShown("bad_path", "that is not a path")
    if asked.startswith("~/"):
        return real_path(Path.home() / asked[2:].lstrip("/"))
    return real_path(root / asked)


def _inside(root: Path, asked: str) -> Path:
    target = _named(root, asked)
    if not target.is_relative_to(root):
        raise NotShown("outside", "only files of the session's folder are changed")
    return target


def _plain(name: str) -> str:
    """A name as a model writes it back: a Mac puts a narrow space in the names of screenshots
    and may keep `й` as two characters."""
    return " ".join(unicodedata.normalize("NFC", name).split())


def _as_on_disk(target: Path) -> Path:
    """The file beside `target` whose name reads the same, when there is just one."""
    wanted = _plain(target.name)
    try:
        same = [item for item in target.parent.iterdir() if _plain(item.name) == wanted]
    except OSError:
        return target
    return real_path(same[0]) if len(same) == 1 else target


def _version(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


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
    named = path.relative_to(root) if path.is_relative_to(root) else path
    return is_denied_path(named) or is_credential_store(path)
