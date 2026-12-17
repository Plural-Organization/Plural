"""Asking the system about another process, and ending one, on every system Plural runs on.

On Unix `os.kill(pid, 0)` only asks whether a process is there. On Windows the same call sends
signal 0, which there is Ctrl+C for a whole console: it must never be made. Windows is asked
through its own calls instead.
"""

import os
import signal
import subprocess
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


def has_console_window() -> bool:
    """Whether this process shows in a console window: a terminal the person started it from.
    Always true off Windows, where a child never opens a window of its own."""
    if sys.platform != "win32":
        return True
    import ctypes

    return bool(ctypes.WinDLL("kernel32").GetConsoleWindow())


def windowless(flags: int, *, shown: bool) -> int:
    """The creation flags for a child: with no console window of our own to share, it gets a
    console that has no window, so it does not open one on the person's screen."""
    return flags if shown else flags | getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)


def leave_a_console_nobody_reads() -> None:
    """On Windows, when the engine was given a console window although nothing of it is a
    terminal (its input, output and errors all go to an app's pipes or to files), the window is a
    black rectangle over the app that shows nothing. The engine lets go of it, and Windows
    closes a console that no program is attached to. From a terminal, where any of the three is
    a console, nothing changes.

    The app asks for no window when it starts the engine; this is for whatever starts it
    without asking, and for a system that opens a window all the same.
    """
    if sys.platform != "win32" or not has_console_window():
        return
    import ctypes
    import msvcrt
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32")
    kernel.GetConsoleMode.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            handle = msvcrt.get_osfhandle(stream.fileno())
        except (AttributeError, OSError, ValueError):
            # No stream, or a closed one: not a console.
            continue
        # `isatty` is true for NUL too, which is what an app gives as "no input". Only a real
        # console has a console mode.
        if kernel.GetConsoleMode(handle, ctypes.byref(wintypes.DWORD())):
            return
    ctypes.WinDLL("kernel32").FreeConsole()


def keep_children_windowless() -> None:
    """On Windows, when this process runs behind an app (no console window), every program it
    starts would otherwise open a console window of its own: git, the shell, a coding agent's
    command, each one a black window over the app. The engine starts programs in many places,
    through `subprocess` and through asyncio (which uses `subprocess.Popen` there), so the flag is
    set where they all meet. Run from a terminal, nothing changes: children share that terminal.
    """
    if sys.platform != "win32" or has_console_window():
        return
    plain = subprocess.Popen.__init__
    if getattr(plain, "_plural_windowless", False):
        return

    def quiet(self: "subprocess.Popen[bytes]", *args: object, **kwargs: object) -> None:
        flags = kwargs.get("creationflags", 0)
        kwargs["creationflags"] = windowless(flags if isinstance(flags, int) else 0, shown=False)
        plain(self, *args, **kwargs)  # type: ignore[arg-type]

    quiet._plural_windowless = True  # type: ignore[attr-defined]
    subprocess.Popen.__init__ = quiet  # type: ignore[method-assign,assignment]
