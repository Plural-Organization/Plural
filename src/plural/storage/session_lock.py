"""One host per session on a computer.

Two hosts on one session would write the same log, and a relay gives the room to whichever opened it
last, so they would take it from each other. The lock is the operating system's: it goes with the
process that holds it, also when that process dies."""

import fcntl
import os
from pathlib import Path

from plural.security.private import private_dir


class SessionBusy(Exception):
    pass


class SessionLock:
    def __init__(self, descriptor: int) -> None:
        self._descriptor: int | None = descriptor

    @classmethod
    def take(cls, database: Path) -> "SessionLock":
        """Locks the session kept in `database`, or raises `SessionBusy`."""
        private_dir(database.parent)
        descriptor = os.open(database.with_suffix(".lock"), os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            os.close(descriptor)
            raise SessionBusy(database.stem) from error
        return cls(descriptor)

    def release(self) -> None:
        # The file stays: removing it would let a waiting host lock a name nobody else sees.
        if self._descriptor is not None:
            os.close(self._descriptor)
            self._descriptor = None
