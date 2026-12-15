"""Asking the system about another process, and ending one, on every system Plural runs on.

On Unix `os.kill(pid, 0)` only asks whether a process is there. On Windows the same call sends
signal 0, which there is Ctrl+C for a whole console: it must never be made. Windows is asked
through its own calls instead.
"""

import os
import signal
import sys
from typing import Final

# Enough to ask for a process's exit code and nothing more.
_QUERY_LIMITED: Final = 0x1000
_STILL_ACTIVE: Final = 259
_ACCESS_DENIED: Final = 5


def alive(pid: int) -> bool:
    """Whether a process with this number runs now. One that belongs to someone else, and
    cannot be asked, is taken as running."""
    if pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
        kernel.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
        kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
        handle = kernel.OpenProcess(_QUERY_LIMITED, False, pid)
        if not handle:
            return ctypes.get_last_error() == _ACCESS_DENIED
        try:
            code = wintypes.DWORD()
            if not kernel.GetExitCodeProcess(handle, ctypes.byref(code)):
                return True
            return code.value == _STILL_ACTIVE
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def end(pid: int, *, force: bool = False) -> None:
    """Asks a process to end, or with `force` ends it. Raises `OSError` when it cannot be.
    Windows has one way to end another process, which is by force either way."""
    if sys.platform == "win32":
        os.kill(pid, signal.SIGTERM)
        return
    os.kill(pid, signal.SIGKILL if force else signal.SIGTERM)
