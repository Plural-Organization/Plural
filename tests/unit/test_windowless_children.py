"""Behind the desktop app on Windows the engine has no console window, and a program it starts
would open one of its own over the app. Every child is started without a window there."""

import subprocess
import sys

import pytest

from plural.security import processes

NO_WINDOW = 0x08000000


def test_a_child_of_a_windowless_engine_gets_no_window() -> None:
    assert processes.windowless(0, shown=False) & NO_WINDOW
    # What the caller asked for is kept.
    assert processes.windowless(0x200, shown=False) == 0x200 | NO_WINDOW


def test_from_a_terminal_children_share_it_as_before() -> None:
    assert processes.windowless(0, shown=True) == 0
    assert processes.windowless(0x200, shown=True) == 0x200


@pytest.mark.skipif(sys.platform == "win32", reason="off Windows no child opens a window")
def test_off_windows_nothing_is_changed() -> None:
    before = subprocess.Popen.__init__
    processes.keep_children_windowless()
    assert subprocess.Popen.__init__ is before
    assert processes.has_console_window()


@pytest.mark.skipif(sys.platform != "win32", reason="console windows are a Windows matter")
def test_on_windows_a_windowless_engine_starts_its_children_windowless(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[int] = []
    plain = subprocess.Popen.__init__

    def record(self: "subprocess.Popen[bytes]", *args: object, **kwargs: object) -> None:
        flags = kwargs.get("creationflags", 0)
        assert isinstance(flags, int)
        seen.append(flags)
        plain(self, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(subprocess.Popen, "__init__", record)
    monkeypatch.setattr(processes, "has_console_window", lambda: False)
    processes.keep_children_windowless()
    done = subprocess.run([sys.executable, "-c", "print(6 * 7)"], capture_output=True, text=True)
    assert done.stdout.strip() == "42"
    assert seen
    assert seen[-1] & NO_WINDOW
    # Asked twice, it is wrapped once.
    wrapped = subprocess.Popen.__init__
    processes.keep_children_windowless()
    assert subprocess.Popen.__init__ is wrapped
