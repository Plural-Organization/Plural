"""A lock on a file that the operating system keeps, on every system Plural runs on.

Such a lock goes with the process that holds it, also when that process dies, which is why the
daemon, a session and the files several programs write are guarded by one. Unix has `flock`.
Windows has no such call, and there a lock is put on one byte of the file instead: a byte far past
anything written to it, since Windows keeps every other program from reading a locked byte.
"""

import os
import sys
import time
from typing import IO, Final

# How long a waiting program sleeps between tries where the system cannot wait for it.
RETRY_S: Final = 0.05
# The byte that stands for the file on Windows.
_BYTE: Final = 1 << 30


def _descriptor(file: int | IO[bytes]) -> int:
    return file if isinstance(file, int) else file.fileno()


if sys.platform == "win32":
    import msvcrt

    def _on_byte(descriptor: int, mode: int) -> None:
        # The call works at the place the file is read from, which is put back afterwards:
        # the holder may go on to write to the file.
        at = os.lseek(descriptor, 0, os.SEEK_CUR)
        try:
            os.lseek(descriptor, _BYTE, os.SEEK_SET)
            msvcrt.locking(descriptor, mode, 1)
        finally:
            os.lseek(descriptor, at, os.SEEK_SET)

    def lock(file: int | IO[bytes], *, wait: bool = True, shared: bool = False) -> None:
        """Takes the lock. Without `wait`, raises `BlockingIOError` when another holds it.
        Windows has one kind of lock here, so a shared one is taken as the only one."""
        descriptor = _descriptor(file)
        while True:
            try:
                _on_byte(descriptor, msvcrt.LK_NBLCK)
            except OSError as error:
                if not wait:
                    raise BlockingIOError(error.errno, "the file is locked") from error
                time.sleep(RETRY_S)
            else:
                return

    def unlock(file: int | IO[bytes]) -> None:
        _on_byte(_descriptor(file), msvcrt.LK_UNLCK)

else:
    import fcntl

    def lock(file: int | IO[bytes], *, wait: bool = True, shared: bool = False) -> None:
        """Takes the lock. Without `wait`, raises `BlockingIOError` when another holds it.
        A shared lock is one any number may hold, as long as nobody holds the whole of it."""
        kind = fcntl.LOCK_SH if shared else fcntl.LOCK_EX
        fcntl.flock(_descriptor(file), kind if wait else kind | fcntl.LOCK_NB)

    def unlock(file: int | IO[bytes]) -> None:
        fcntl.flock(_descriptor(file), fcntl.LOCK_UN)
