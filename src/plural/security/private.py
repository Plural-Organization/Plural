"""Folders that hold a person's secrets (the host key, keys, sessions) belong to that person alone.

A folder made with the default permissions is open to everyone on the computer to read (`0755`),
and other parts of Plural trust it only when it is closed: the daemon's socket is safe because
no one else can reach its folder. So a folder made here is private from the start, and one that
an earlier version, a client or a restored backup left open is closed the next time it is used.

Windows has no such modes. A folder there takes its rights from the folder above it, and a
person's home is theirs alone, so the usual place is private already. One that Plural makes is
still given to its owner alone, for a data directory someone put elsewhere; one that was there
before is left as it is, since its rights cannot be read without a program of the system's."""

import contextlib
import os
import stat
import subprocess
import sys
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
            if sys.platform == "win32":
                _owner_alone(folder)
    if sys.platform != "win32" and path.is_dir():
        close(path)
    return path


def _owner_alone(folder: Path) -> bool:
    """Gives a folder on Windows to the person running Plural and to nobody else.

    The right is granted first and what the folder took from above is dropped second, so a
    grant that fails leaves the folder as it was and never one that nobody can open."""
    icacls = Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" / "icacls.exe"
    name = os.environ.get("USERNAME", "")
    domain = os.environ.get("USERDOMAIN", "")
    if not name:
        log.warning("private.not_closed", folder=str(folder), error="no user name")
        return False
    owner = f"{domain}\\{name}" if domain else name
    for change in (["/grant:r", f"{owner}:(OI)(CI)F"], ["/inheritance:r"]):
        try:
            done = subprocess.run(
                [str(icacls), str(folder), *change],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.SubprocessError) as error:
            log.warning("private.not_closed", folder=str(folder), error=str(error))
            return False
        if done.returncode != 0:
            log.warning("private.not_closed", folder=str(folder), error=done.stdout.strip()[-200:])
            return False
    return True


def close(folder: Path) -> bool:
    """Takes the group's and others' rights off a folder of the person's own. True if it changed.
    On Windows nothing is changed: see the top of this file."""
    if sys.platform == "win32":
        return False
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


def owner_only(descriptor: int) -> None:
    """Closes an open file to everyone but its owner. On Windows a file has no mode of its own
    to set: it takes its rights from its folder, which is the person's alone."""
    if sys.platform != "win32":
        os.fchmod(descriptor, 0o600)
