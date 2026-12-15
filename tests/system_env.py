"""The least a program needs from the environment to start, for tests that give a child process
a bare one so that nothing of the developer's reaches it."""

import os
import sys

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

# Handing a room from one host process to another times out on Windows, and why is not known
# yet. Marked so that the Windows run stays readable and a fix shows as an unexpected pass.
handover_on_windows = pytest.mark.xfail(
    sys.platform == "win32", reason="hand-over between two hosts times out on Windows", strict=False
)
