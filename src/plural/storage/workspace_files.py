"""A file of a session's folder, read for the app to show beside the chat."""

from dataclasses import dataclass
from pathlib import Path
from typing import Final

SHOWN_BYTES: Final = 512 * 1024


class NotShown(Exception):
    """Why a file is not shown: `code` is what the app is told."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class Shown:
    path: str
    text: str
    truncated: bool


def read_in(workspace: Path, asked: str) -> Shown:
    """`asked`, relative to the folder or absolute inside it. Links are followed before the check,
    so one that leads out of the folder is refused like a `..`."""
    if not asked or "\0" in asked:
        raise NotShown("bad_path", "that is not a path")
    root = workspace.resolve()
    target = (root / asked).resolve()
    if not target.is_relative_to(root):
        raise NotShown("outside", "only files of the session's folder are shown")
    if not target.is_file():
        raise NotShown("no_file", "the folder has no such file")
    with target.open("rb") as file:
        data = file.read(SHOWN_BYTES + 1)
    if b"\0" in data[:8192]:
        raise NotShown("binary", "this file is not text")
    truncated = len(data) > SHOWN_BYTES
    text = data[:SHOWN_BYTES].decode("utf-8", errors="replace")
    return Shown(path=target.relative_to(root).as_posix(), text=text, truncated=truncated)
