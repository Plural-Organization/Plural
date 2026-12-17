"""The socket only the person at this computer can open (ADR 0022).

The file system is the proof: the directory is the user's own and closed to everyone else, and the
socket inside it is mode 0600, so a program that can connect is a program of this user.

Windows has no such socket that both Python and Node can use, so there the same path holds a
door file instead (ADR 0041): the loopback port the daemon listens on for apps and a secret made
when it started. The folder is still the proof. Anyone on the computer can connect to the port,
but only a program that can read the person's own folder knows the secret, and a request
without it is refused before it reaches the app."""

import contextlib
import json
import os
import secrets
import socket
import stat
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from plural.security.private import close, owner_alone, private_dir, shared_by_nature

SOCKET_NAME: Final = "daemon.sock"
# sun_path holds 104 bytes on macOS and 108 on Linux, with the terminating zero.
MAX_PATH_BYTES: Final = 100
PROBE_S: Final = 0.5


class LocalSocketError(Exception):
    """The socket cannot be offered; the daemon goes on without it and says why."""


# The header a request through the door file's port carries the secret in.
DOOR_HEADER: Final = "x-plural-door"


@dataclass(frozen=True, slots=True)
class Door:
    """What the daemon listens on for the apps of this computer, and the secret a request has
    to carry: None on a Unix socket, where being able to connect is the proof."""

    sock: socket.socket
    secret: str | None = None


def supported() -> bool:
    return sys.platform == "win32" or hasattr(socket, "AF_UNIX")


def socket_path(state_dir: Path) -> Path:
    return state_dir / SOCKET_NAME


def listen(path: Path) -> Door:
    """A listening socket at `path` that no other user can reach."""
    if sys.platform == "win32":
        return _listen_behind_door(path)
    if not supported():
        raise LocalSocketError("this computer has no Unix sockets")
    if len(os.fsencode(path)) > MAX_PATH_BYTES:
        raise LocalSocketError(
            f"{path} is too long for a socket: give a shorter place with --socket "
            "(PLURAL_DAEMON_SOCKET) or a shorter data directory"
        )
    directory = path.parent
    private_dir(directory)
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
    return Door(sock)


def _listen_behind_door(path: Path) -> Door:
    """A loopback port of the system's choosing, and the door file that names it and its secret.

    One daemon runs for a data directory (its lock sees to that), so a door file found here was
    left by one that is gone, and is replaced. It is written whole under another name and moved
    into place: a reader never finds half of one."""
    directory = path.parent
    private_dir(directory)
    _require_own_folder(directory)
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    name: str | None = None
    try:
        # Without this another user's program may bind the same port beside the daemon and
        # take its connections (Windows lets a socket that asks for address reuse do so).
        if exclusive := getattr(socket, "SO_EXCLUSIVEADDRUSE", None):
            sock.setsockopt(socket.SOL_SOCKET, exclusive, 1)
        sock.bind(("127.0.0.1", 0))
        sock.listen(socket.SOMAXCONN)
        sock.setblocking(False)
        secret = secrets.token_urlsafe(32)
        door = json.dumps({"port": sock.getsockname()[1], "secret": secret})
        handle, name = tempfile.mkstemp(dir=directory, prefix=f".{path.name}.")
        # Closed to others while it is still empty: the secret is never in a file they can read.
        if not owner_alone(Path(name)):
            os.close(handle)
            raise LocalSocketError(f"cannot keep {path} from other users of this computer")
        with os.fdopen(handle, "w", encoding="utf-8") as file:
            file.write(door)
        os.replace(name, path)
        name = None
    except OSError as error:
        sock.close()
        raise LocalSocketError(f"cannot listen for apps at {path}: {error}") from error
    except LocalSocketError:
        sock.close()
        raise
    finally:
        if name is not None:
            with contextlib.suppress(OSError):
                os.unlink(name)
    return Door(sock, secret)


def _require_own_folder(directory: Path) -> None:
    """The door file's folder has to be the person's alone, as the socket's is: someone who can
    write there can put a door of their own in its place, and the apps would follow it.

    A folder that is shared by its nature is refused instead of being taken over. Any other is
    given to its owner alone, as an open folder of the person's own is closed on Unix, and the
    daemon goes on without the door when that cannot be done."""
    if shared_by_nature(directory):
        raise LocalSocketError(
            f"{directory} is shared with other programs: keep Plural's data and its socket in "
            "a folder of their own"
        )
    if not owner_alone(directory.resolve()):
        raise LocalSocketError(f"cannot keep {directory} from other users of this computer")


def release(path: Path) -> None:
    """Removes the socket file when the daemon stops."""
    with contextlib.suppress(FileNotFoundError):
        path.unlink()


def _require_private(directory: Path) -> None:
    info = directory.stat()
    if info.st_uid != os.getuid():
        raise LocalSocketError(f"{directory} belongs to another user")
    if info.st_mode & 0o077:
        # The person's own folder, left open by an older version or a backup: close it, which is
        # what the socket asks for, rather than leave the apps with no way to the daemon.
        close(directory)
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
