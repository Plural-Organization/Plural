"""Folders that hold a person's secrets (the host key, keys, sessions) belong to that person alone.

A folder made with the default permissions is open to everyone on the computer to read (`0755`),
and other parts of Plural trust it only when it is closed: the daemon's socket is safe because
no one else can reach its folder. So a folder made here is private from the start, and one that
an earlier version, a client or a restored backup left open is closed the next time it is used."""

import contextlib
import os
import stat
from pathlib import Path

import structlog

log = structlog.get_logger()

PRIVATE: int = 0o700


def private_dir(path: Path) -> Path:
    """Makes `path` and the folders missing above it, each private, and closes `path` if it is open.

    A folder that belongs to someone else, or that cannot be changed, is left as it is: whoever
    needs it private checks it and says so. Only the last folder is narrowed, never the home folder
    or another folder above it that already existed."""
    missing: list[Path] = []
    here = path
    while not here.exists() and here != here.parent:
        missing.append(here)
        here = here.parent
    for folder in reversed(missing):
        # `mkdir(parents=True, mode=...)` gives only the last folder that mode, so one at a time.
        with contextlib.suppress(FileExistsError):
            folder.mkdir(mode=PRIVATE)
    if path.is_dir():
        close(path)
    return path


def close(folder: Path) -> bool:
    """Takes the group's and others' rights off a folder of the person's own. True if it changed."""
    try:
        info = folder.stat()
        if info.st_uid != os.getuid() or not info.st_mode & 0o077:
            return False
        folder.chmod(stat.S_IMODE(info.st_mode) & ~0o077 | PRIVATE)
    except OSError as error:
        log.warning("private.not_closed", folder=str(folder), error=str(error))
        return False
    log.info("private.closed", folder=str(folder))
    return True
