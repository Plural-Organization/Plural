"""One daemon for one data directory.

A daemon is found by its port, and a program that cannot find one on the port it expected is
tempted to start another on a free one. The lock is the answer that does not depend on a port: the
operating system gives it to one process, and keeps it until that process ends, however it ends."""

import contextlib
import os
from pathlib import Path
from typing import Final

try:
    import fcntl
except ImportError:  # Windows has no sockets for the apps either, so no daemon to protect.
    fcntl = None  # type: ignore[assignment]

from plural.security.private import private_dir

LOCK_NAME: Final = "daemon.lock"


class DaemonLock:
    """The right to be this computer's daemon. Keep it until the process ends."""

    def __init__(self, descriptor: int | None, path: Path) -> None:
        self._descriptor = descriptor
        self.path = path

    @classmethod
    def take(cls, state_dir: Path) -> "DaemonLock | None":
        """The lock, or None when another daemon of this data directory holds it."""
        path = private_dir(state_dir) / LOCK_NAME
        if fcntl is None:
            return cls(None, path)
        descriptor = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.close(descriptor)
            return None
        os.ftruncate(descriptor, 0)
        os.write(descriptor, f"{os.getpid()}\n".encode())
        return cls(descriptor, path)

    @staticmethod
    def holder(state_dir: Path) -> int | None:
        """The process that holds the lock, as far as it says: for a message, not for a decision."""
        try:
            return int((state_dir / LOCK_NAME).read_text().strip())
        except (OSError, ValueError):
            return None

    @staticmethod
    def running(state_dir: Path) -> int | None:
        """The daemon of this data directory: the process that holds the lock now, or None.
        0.4.9 writes the same lock, so its daemon is found the same way."""
        if fcntl is None:
            return None
        try:
            descriptor = os.open(state_dir / LOCK_NAME, os.O_RDONLY)
        except OSError:
            return None
        try:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                return DaemonLock.holder(state_dir)
            fcntl.flock(descriptor, fcntl.LOCK_UN)
            return None
        finally:
            os.close(descriptor)

    def release(self) -> None:
        if self._descriptor is None:
            return
        with contextlib.suppress(OSError):
            os.close(self._descriptor)
        self._descriptor = None
