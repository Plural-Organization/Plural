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

from plural.security.paths import real_path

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
    if path.is_dir():
        if sys.platform == "win32":
            _close_on_windows(path)
        else:
            close(path)
    return path


def shared_by_nature(folder: Path) -> bool:
    """Whether a folder is one other programs use too, which Plural must never take over: the
    person's home, a folder above it, the root of a drive."""
    resolved = real_path(folder)
    home = real_path(Path.home())
    return resolved == home or resolved in home.parents or resolved.parent == resolved


def owner_alone(path: Path) -> bool:
    """Gives a folder or a file on Windows to the person running Plural and to nobody else.
    False when it could not be done, for a caller that must not go on with it open. Elsewhere
    there is nothing to do here: modes do it."""
    return sys.platform != "win32" or _owner_alone(path)


# Folders already seen in this process, so the system's programs are run once for each.
_seen: set[Path] = set()
_sid: str | None = None


def _system(program: str) -> str:
    return str(Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" / program)


def _run(arguments: list[str]) -> subprocess.CompletedProcess[str] | None:
    try:
        return subprocess.run(
            arguments,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return None


def _own_sid() -> str | None:
    """The security id of the account this process runs as, from the system and not from the
    environment: USERNAME can name someone else (`runas /env`, a service)."""
    global _sid
    if _sid is None:
        done = _run([_system("whoami.exe"), "/user", "/fo", "csv", "/nh"])
        found = done.stdout.strip().rsplit(",", 1)[-1].strip('"') if done else ""
        if done is not None and done.returncode == 0 and found.startswith("S-1-"):
            _sid = found
    return _sid


def _owner_alone(path: Path) -> bool:
    """Gives a folder or a file on Windows to the account running Plural and to nobody else.

    The right is granted first and what it took from above is dropped second, so a grant that
    fails leaves it as it was and never something nobody can open."""
    sid = _own_sid()
    if sid is None:
        log.warning("private.not_closed", folder=str(path), error="cannot tell whose it is")
        return False
    # What is in a folder takes the right from it; a file has nothing below it to hand it to.
    right = f"*{sid}:(OI)(CI)F" if path.is_dir() else f"*{sid}:F"
    for change in (["/grant:r", right], ["/inheritance:r"]):
        done = _run([_system("icacls.exe"), str(path), *change])
        if done is None or done.returncode != 0:
            error = done.stdout.strip()[-200:] if done else "icacls did not run"
            log.warning("private.not_closed", folder=str(path), error=error)
            return False
    return True


def _close_on_windows(folder: Path) -> None:
    """A folder that was there before Plural, on Windows. Inside the person's home it takes its
    rights from there and is theirs alone already. Anywhere else (a data directory on another
    drive, where every user may read by default) it is given to its owner alone, once in the
    life of this process. One that is shared by its nature is never touched."""
    resolved = folder.resolve()
    if resolved in _seen:
        return
    _seen.add(resolved)
    home = Path.home().resolve()
    if home in resolved.parents or shared_by_nature(resolved):
        return
    _owner_alone(resolved)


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
