"""The least a program needs from the environment to start, for tests that give a child process
a bare one so that nothing of the developer's reaches it."""

import os
import sys
from collections.abc import Generator
from contextlib import contextmanager

import pytest

# Windows cannot open a socket without knowing where the system is, and finds programs by PATHEXT.
_WINDOWS = ("SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "PATH", "TEMP", "TMP")
_WINDOWS_HOME = ("USERPROFILE", "USERNAME", "LOCALAPPDATA", "APPDATA", "PROGRAMFILES")
_UNIX_PATH = "/usr/bin:/bin"

BARE_ENV: dict[str, str] = (
    {name: os.environ[name] for name in (*_WINDOWS, *_WINDOWS_HOME) if name in os.environ}
    if sys.platform == "win32"
    else {"PATH": _UNIX_PATH}
)

# For a test that checks a Unix file mode, stands a shell script in for a program, or puts a
# program on PATH by replacing `shutil.which`, which is not how a program is found on Windows.
# What such a test guards is checked there by Windows' own tests and the Windows run.
unix_only = pytest.mark.skipif(
    sys.platform == "win32", reason="checks Unix file modes or runs a script as a program"
)


@contextmanager
def full_disk() -> Generator[None]:
    """Lets no file grow past 4096 bytes, so writing a longer one runs out in the middle."""
    assert sys.platform != "win32"
    import resource

    soft, hard = resource.getrlimit(resource.RLIMIT_FSIZE)
    resource.setrlimit(resource.RLIMIT_FSIZE, (4096, hard))
    try:
        yield
    finally:
        resource.setrlimit(resource.RLIMIT_FSIZE, (soft, hard))
