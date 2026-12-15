import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest
from tests.system_env import unix_only
from typer.testing import CliRunner

from plural.cli.main import app
from plural.daemon.lock import LOCK_NAME, DaemonLock


@unix_only
def test_the_first_daemon_takes_the_lock_and_names_itself(tmp_path: Path) -> None:
    lock = DaemonLock.take(tmp_path)
    assert lock is not None
    try:
        assert DaemonLock.holder(tmp_path) == os.getpid()
        assert stat.S_IMODE((tmp_path / LOCK_NAME).stat().st_mode) == 0o600
    finally:
        lock.release()


def test_a_second_daemon_of_the_same_data_directory_is_refused(tmp_path: Path) -> None:
    first = DaemonLock.take(tmp_path)
    assert first is not None
    try:
        assert DaemonLock.take(tmp_path) is None
    finally:
        first.release()


def test_the_lock_is_free_again_when_its_holder_lets_go(tmp_path: Path) -> None:
    first = DaemonLock.take(tmp_path)
    assert first is not None
    first.release()
    again = DaemonLock.take(tmp_path)
    assert again is not None
    again.release()


def test_another_data_directory_is_another_daemon(tmp_path: Path) -> None:
    one, two = tmp_path / "one", tmp_path / "two"
    first, second = DaemonLock.take(one), DaemonLock.take(two)
    assert first is not None
    assert second is not None
    first.release()
    second.release()


def test_a_daemon_that_dies_does_not_keep_the_lock(tmp_path: Path) -> None:
    script = (
        "import os, sys\n"
        "from pathlib import Path\n"
        "from plural.daemon.lock import DaemonLock\n"
        "sys.stdout.write('held' if DaemonLock.take(Path(sys.argv[1])) else 'refused')\n"
        "sys.stdout.flush()\n"
        "os._exit(0)\n"  # no release: the system lets the lock go with the process
    )
    done = subprocess.run(
        [sys.executable, "-c", script, str(tmp_path)],
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )
    assert done.stdout == "held"
    lock = DaemonLock.take(tmp_path)
    assert lock is not None
    lock.release()


def test_the_daemon_command_does_nothing_when_one_runs_already(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The apps start `plural daemon` when nothing answers; a second one, on another port or
    # not, must leave at once instead of becoming one more of a pile.
    monkeypatch.setenv("PLURAL_DATA_DIR", str(tmp_path))
    held = DaemonLock.take(tmp_path)
    assert held is not None
    try:
        result = CliRunner().invoke(app, ["daemon", "--port", "47999"])
    finally:
        held.release()
    assert result.exit_code == 0
    assert "already running" in result.output
    assert str(os.getpid()) in result.output
