"""How a file of the project is read and written: by the agent, by undo and by the document
editor."""

import errno
import os
import secrets
import shutil
import stat
from collections.abc import Generator
from contextlib import contextmanager, suppress
from io import FileIO
from pathlib import Path
from typing import BinaryIO, Final

# The largest file that is read whole.
MAX_READ_BYTES: Final = 50_000_000
# Where a system shows its devices and processes as files; Plural's own open files are among them.
SYSTEM_FOLDERS: Final = ("/dev", "/proc")


_NO_WAIT: Final = getattr(os, "O_NONBLOCK", 0)


@contextmanager
def open_file(path: Path) -> Generator[BinaryIO]:
    """A file of the project, to read. Not a pipe, which would be waited for, nor a device, which
    has no end."""
    real = Path(os.path.realpath(path))
    if any(real.is_relative_to(folder) for folder in SYSTEM_FOLDERS):
        raise OSError(errno.EINVAL, "belongs to the system and is not read", str(path))
    # Without waiting for whoever writes to a pipe.
    with open(real, "rb", opener=lambda name, flags: os.open(name, flags | _NO_WAIT)) as file:
        was = os.fstat(file.fileno())
        if not stat.S_ISREG(was.st_mode):
            raise OSError(errno.EINVAL, "is not a file with contents", str(path))
        if was.st_size > MAX_READ_BYTES:
            raise OSError(
                errno.EFBIG,
                f"has {was.st_size:,} bytes, and at most {MAX_READ_BYTES:,} are read at once; "
                "use a command that takes the part you need",
                str(path),
            )
        yield file


def read_file(path: Path) -> bytes:
    with open_file(path) as file:
        # Bounded also for a file that grows while it is read.
        return file.read(MAX_READ_BYTES)


def write_file(path: Path, data: bytes) -> None:
    """Writes a file so that a disk that fills up, or a computer that goes down, leaves the old
    one: the new one is written beside it and then takes its place. A link stays a link."""
    path = Path(os.path.realpath(path))
    try:
        # Opened, not only looked at: a file that may not be written is refused, not replaced.
        with path.open("r+b", buffering=0) as file:
            was = os.fstat(file.fileno())
    except FileNotFoundError:
        path.parent.mkdir(parents=True, exist_ok=True)
        _create(path, data)
        return
    # The other names of a file with several would go on leading to the old one.
    if was.st_nlink > 1 or not _replace(path, was, data):
        _overwrite(path, data)


def _replace(path: Path, was: os.stat_result, data: bytes) -> bool:
    """False where a new file cannot stand in for the old: the folder takes none, the file belongs
    to someone else, or, on Windows, another program has it open."""
    fresh = path.with_name(f".plural-{secrets.token_hex(4)}.tmp")
    try:
        _create(fresh, data)
    except OSError as error:
        # Refused by the folder, or a longer path than the system takes.
        if error.errno in (errno.EACCES, errno.EPERM, errno.ENAMETOOLONG, errno.ENOENT):
            return False
        raise
    try:
        now = fresh.stat()
        if (now.st_uid, now.st_gid) != (was.st_uid, was.st_gid):
            return False
        shutil.copystat(path, fresh)
        os.utime(fresh)
        os.replace(fresh, path)
    except OSError:
        return False
    finally:
        fresh.unlink(missing_ok=True)
    return True


def _create(path: Path, data: bytes) -> None:
    """A file that is not there yet: whole, or not at all."""
    file = path.open("xb", buffering=0)
    try:
        with file:
            _fill(file, data)
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def _overwrite(path: Path, data: bytes) -> None:
    with path.open("r+b", buffering=0) as file:
        old = file.read()
        try:
            _fill(file, data)
        except BaseException:
            with suppress(OSError):
                _fill(file, old)
            raise


def _fill(file: FileIO, data: bytes) -> None:
    file.seek(0)
    rest = memoryview(data)
    while rest:
        rest = rest[file.write(rest) :]
    # Cut last: until then the disk still holds room for what was there.
    file.truncate()
    os.fsync(file.fileno())
