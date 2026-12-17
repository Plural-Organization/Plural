import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from tests.system_env import unix_only
from typer.testing import CliRunner

from plural.cli import stop as stop_module
from plural.cli.main import app
from plural.cli.stop import Proc, is_daemon, is_plural, select, terminate
from plural.daemon.lock import DaemonLock


def test_plural_programs_are_told_from_other_commands() -> None:
    assert is_plural("/home/a/.local/share/plural/plural-host/plural-host daemon --port 47831")
    assert is_plural("/venv/bin/python3 /venv/bin/plural-host relay --port 8787")
    assert is_plural("python -c from plural.cli.main import app; app() daemon --port 47831")
    assert is_plural("uv run plural-host host --json")
    assert is_plural("plural")
    assert is_plural("/home/a/.local/share/plural/plural/plural daemon --port 47831")
    assert not is_plural("/venv/bin/python3 .venv/bin/plural-accounts")
    assert not is_plural("vim plural-host")
    assert not is_plural("")


def test_only_the_daemon_is_a_daemon() -> None:
    assert is_daemon("plural-host daemon --port 47831")
    assert is_daemon("plural daemon --port 47831")
    assert not is_daemon("plural-host host --json --workspace /w")


PROCS = [
    Proc(1, 0, "/sbin/launchd"),
    Proc(100, 1, "plural-host daemon --port 47831"),
    Proc(101, 100, "plural-host host --json --workspace /w"),
    Proc(102, 101, "npm exec @playwright/mcp"),
    Proc(103, 102, "node playwright-mcp"),
    Proc(200, 1, "plural-host relay --port 8787"),
    Proc(300, 1, "/venv/bin/python3 .venv/bin/plural-accounts"),
    Proc(400, 1, "zsh"),
    Proc(401, 400, "plural"),
    Proc(402, 401, "plural-host host --json"),
    Proc(403, 402, "claude"),
    Proc(500, 1, "/stand/.venv/bin/plural daemon --port 48989"),
    Proc(501, 500, "/stand/.venv/bin/plural host --json"),
]


def pids(found: list[Proc]) -> set[int]:
    return {item.pid for item in found}


def test_everything_of_plural_goes_with_what_it_started() -> None:
    found = select(PROCS, daemon_only=False, me=999)
    assert pids(found) == {100, 101, 102, 103, 200, 401, 402, 403, 500, 501}


def test_the_daemon_scope_leaves_relays_and_terminals_alone() -> None:
    found = select(PROCS, daemon_only=True, me=999, daemon=100)
    assert pids(found) == {100, 101, 102, 103}


def test_the_daemon_scope_leaves_another_data_directorys_daemon_alone() -> None:
    assert pids(select(PROCS, daemon_only=True, me=999, daemon=500)) == {500, 501}
    # No daemon of its own, or a lock naming something that is not a daemon: nothing goes.
    assert select(PROCS, daemon_only=True, me=999, daemon=None) == []
    assert select(PROCS, daemon_only=True, me=999, daemon=400) == []


def test_the_lock_names_the_running_daemon_and_only_while_it_runs(tmp_path: Path) -> None:
    assert DaemonLock.running(tmp_path) is None
    lock = DaemonLock.take(tmp_path)
    assert lock is not None
    assert DaemonLock.running(tmp_path) == os.getpid()
    lock.release()
    assert DaemonLock.running(tmp_path) is None


def test_the_command_and_what_it_runs_under_are_never_chosen() -> None:
    procs = [*PROCS, Proc(500, 401, "/bin/sh -c plural stop"), Proc(501, 500, "plural stop")]
    found = select(procs, daemon_only=False, me=501)
    assert not pids(found) & {401, 500, 501}
    assert 402 in pids(found)


def spawn(code: str) -> subprocess.Popen[bytes]:
    child = subprocess.Popen([sys.executable, "-c", code], start_new_session=True)
    threading.Thread(target=child.wait, daemon=True).start()
    time.sleep(0.4)
    return child


@unix_only
def test_a_process_that_will_not_end_is_killed_after_the_grace() -> None:
    polite = spawn("import time; time.sleep(60)")
    stubborn = spawn(
        "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)"
    )
    ended, killed = terminate([polite.pid, stubborn.pid], grace_s=1.0, alive=_alive)
    assert ended == [polite.pid]
    assert killed == [stubborn.pid]
    time.sleep(0.3)
    assert not _alive(polite.pid)
    assert not _alive(stubborn.pid)


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def test_the_command_lists_and_stops(monkeypatch: pytest.MonkeyPatch) -> None:
    stopped: list[list[int]] = []

    def record(found: list[int]) -> tuple[list[int], list[int]]:
        stopped.append(found)
        return [], []

    monkeypatch.setattr(stop_module, "snapshot", lambda: PROCS)
    monkeypatch.setattr(stop_module, "terminate", record)
    monkeypatch.setattr(stop_module, "_own_daemon", lambda: 100)
    result = CliRunner().invoke(app, ["stop", "--dry-run"])
    assert result.exit_code == 0
    assert "10 would stop" in result.output
    assert stopped == []
    CliRunner().invoke(app, ["stop", "--daemon"])
    assert sorted(stopped[0]) == [100, 101, 102, 103]


def test_nothing_running_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stop_module, "snapshot", lambda: [Proc(1, 0, "launchd")])
    result = CliRunner().invoke(app, ["stop"])
    assert result.exit_code == 0
    assert "Nothing of Plural is running" in result.output


def test_a_windows_command_line_is_read_as_plural() -> None:
    assert is_plural('"C:\\Program Files\\Plural\\resources\\plural\\plural.exe" daemon --port 1')
    assert is_daemon('"C:\\Program Files\\Plural\\resources\\plural\\plural.exe" daemon --port 1')
    assert is_plural("C:\\Users\\a\\plural.exe host")
    assert not is_plural('"C:\\Program Files\\Git\\bin\\bash.exe" -c plural')


def test_the_windows_process_list_is_read_from_cim() -> None:
    text = (
        '[{"ProcessId":4,"ParentProcessId":0,"CommandLine":null},'
        '{"ProcessId":10,"ParentProcessId":4,"CommandLine":"plural.exe daemon"}]'
    )
    assert stop_module.from_cim(text) == [Proc(4, 0, ""), Proc(10, 4, "plural.exe daemon")]
    one = '{"ProcessId":10,"ParentProcessId":4,"CommandLine":"x"}'
    assert stop_module.from_cim(one) == [Proc(10, 4, "x")]
