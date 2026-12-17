import contextlib
import os
import socket
import stat
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

from plural.daemon.local import MAX_PATH_BYTES, LocalSocketError, listen, release

pytestmark = pytest.mark.skipif(
    sys.platform == "win32",
    reason="Windows has a door file in place of the socket: see test_local_door.py",
)


@pytest.fixture
def short_dir() -> Iterator[Path]:
    # A socket path is short (104 bytes on a Mac), which pytest's temporary path is not.
    with tempfile.TemporaryDirectory(prefix="pl-") as name:
        yield Path(name)


def test_the_socket_is_the_users_alone(short_dir: Path) -> None:
    path = short_dir / "daemon.sock"
    before = os.umask(0o022)
    os.umask(before)
    sock = listen(path).sock
    try:
        assert stat.S_ISSOCK(path.stat().st_mode)
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        # Making it did not leave the process with another umask.
        current = os.umask(0o022)
        os.umask(current)
        assert current == before
    finally:
        sock.close()
        release(path)
    assert not path.exists()


def test_a_directory_that_does_not_exist_is_made_private(short_dir: Path) -> None:
    path = short_dir / "state" / "daemon.sock"
    sock = listen(path).sock
    try:
        assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    finally:
        sock.close()


def test_a_directory_open_to_others_is_closed_not_refused(short_dir: Path) -> None:
    # An older version, a client or a backup left the person's own folder at 0755. That used to
    # leave the daemon with no socket (and the apps starting a daemon every half minute).
    short_dir.chmod(0o755)
    sock = listen(short_dir / "daemon.sock").sock
    try:
        assert stat.S_IMODE(short_dir.stat().st_mode) == 0o700
        assert stat.S_ISSOCK((short_dir / "daemon.sock").stat().st_mode)
    finally:
        sock.close()


def test_a_directory_that_cannot_be_closed_is_still_refused(
    short_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    short_dir.chmod(0o755)

    def refuse(folder: Path) -> bool:
        return False

    # Neither the folder maker nor the check can close it (say, a folder we may not change).
    monkeypatch.setattr("plural.security.private.close", refuse)
    monkeypatch.setattr("plural.daemon.local.close", refuse)
    with pytest.raises(LocalSocketError, match="open to other users"):
        listen(short_dir / "daemon.sock")
    assert not (short_dir / "daemon.sock").exists()


def test_a_socket_left_by_a_dead_daemon_is_replaced(short_dir: Path) -> None:
    path = short_dir / "daemon.sock"
    dead = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    dead.bind(os.fspath(path))
    dead.close()  # the file stays, nobody listens
    assert path.exists()
    sock = listen(path).sock
    sock.close()


def test_a_socket_that_still_answers_is_not_taken(short_dir: Path) -> None:
    path = short_dir / "daemon.sock"
    first = listen(path).sock
    try:
        with pytest.raises(LocalSocketError, match="already listens"):
            listen(path)
        # The first daemon's socket is untouched.
        probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        probe.settimeout(2)
        probe.connect(os.fspath(path))
        probe.close()
    finally:
        first.close()


def test_a_file_that_is_not_a_socket_is_never_removed(short_dir: Path) -> None:
    path = short_dir / "daemon.sock"
    path.write_text("mine")
    with pytest.raises(LocalSocketError, match="not a socket"):
        listen(path)
    assert path.read_text() == "mine"


def test_a_path_too_long_for_a_socket_says_so(short_dir: Path) -> None:
    long = short_dir / ("x" * MAX_PATH_BYTES) / "daemon.sock"
    with pytest.raises(LocalSocketError, match="too long"):
        listen(long)


def test_releasing_a_socket_that_is_gone_is_fine(short_dir: Path) -> None:
    with contextlib.suppress(FileNotFoundError):
        release(short_dir / "none.sock")
