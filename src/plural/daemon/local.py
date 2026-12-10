"""The socket only the person at this computer can open (ADR 0022).

The file system is the proof: the directory is the user's own and closed to everyone else, and the
socket inside it is mode 0600, so a program that can connect is a program of this user."""

import contextlib
import os
import socket
import stat
import sys
from pathlib import Path
from typing import Final

SOCKET_NAME: Final = "daemon.sock"
# sun_path holds 104 bytes on macOS and 108 on Linux, with the terminating zero.
MAX_PATH_BYTES: Final = 100
PROBE_S: Final = 0.5


class LocalSocketError(Exception):
    """The socket cannot be offered; the daemon goes on without it and says why."""


def supported() -> bool:
    return sys.platform != "win32" and hasattr(socket, "AF_UNIX")


def socket_path(state_dir: Path) -> Path:
    return state_dir / SOCKET_NAME


def listen(path: Path) -> socket.socket:
    """A listening socket at `path` that no other user can reach."""
    if not supported():
        raise LocalSocketError("this computer has no Unix sockets")
    if len(os.fsencode(path)) > MAX_PATH_BYTES:
        raise LocalSocketError(
            f"{path} is too long for a socket: give a shorter place with --socket "
            "(PLURAL_DAEMON_SOCKET) or a shorter data directory"
        )
    directory = path.parent
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    _require_private(directory)
    _clear_stale(path)
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    # Made with no rights for the group or others from the first moment, not narrowed after.
    previous = os.umask(0o177)
    try:
        sock.bind(os.fspath(path))
    except OSError as error:
        sock.close()
        raise LocalSocketError(f"cannot listen on {path}: {error}") from error
    finally:
        os.umask(previous)
    os.chmod(path, 0o600)
    sock.listen(socket.SOMAXCONN)
    sock.setblocking(False)
    return sock


def release(path: Path) -> None:
    """Removes the socket file when the daemon stops."""
    with contextlib.suppress(FileNotFoundError):
        path.unlink()


def _require_private(directory: Path) -> None:
    info = directory.stat()
    if info.st_uid != os.getuid():
        raise LocalSocketError(f"{directory} belongs to another user")
    if info.st_mode & 0o077:
        # Plural's own folder, made open by a tool with the usual umask. Closing it is safe:
        # without it the daemon runs with no socket and every app start adds another daemon.
        with contextlib.suppress(OSError):
            directory.chmod(0o700)
        if directory.stat().st_mode & 0o077:
            raise LocalSocketError(f"{directory} is open to other users: run chmod 700 on it")


def _clear_stale(path: Path) -> None:
    """Removes a socket a daemon left behind; leaves one that still answers."""
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return
    if not stat.S_ISSOCK(info.st_mode):
        raise LocalSocketError(f"{path} exists and is not a socket")
    if info.st_uid != os.getuid():
        raise LocalSocketError(f"{path} belongs to another user")
    probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    probe.settimeout(PROBE_S)
    try:
        probe.connect(os.fspath(path))
    except (ConnectionRefusedError, FileNotFoundError):
        # Nobody listens: a daemon that died without cleaning up.
        with contextlib.suppress(FileNotFoundError):
            path.unlink()
        return
    except OSError as error:
        raise LocalSocketError(f"{path} does not answer and is not free: {error}") from error
    finally:
        probe.close()
    raise LocalSocketError(f"a daemon already listens on {path}")
