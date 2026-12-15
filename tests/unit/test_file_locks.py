import os
import threading
import time
from pathlib import Path

import pytest

from plural.security.locks import lock, unlock


def opened(path: Path) -> int:
    return os.open(path, os.O_RDWR | os.O_CREAT, 0o600)


def test_a_lock_another_holds_is_not_given(tmp_path: Path) -> None:
    first, second = opened(tmp_path / "l"), opened(tmp_path / "l")
    lock(first, wait=False)

    with pytest.raises(BlockingIOError):
        lock(second, wait=False)

    os.close(first)
    os.close(second)


def test_a_lock_given_back_is_free(tmp_path: Path) -> None:
    first, second = opened(tmp_path / "l"), opened(tmp_path / "l")
    lock(first, wait=False)
    unlock(first)

    lock(second, wait=False)

    os.close(first)
    os.close(second)


def test_closing_the_file_gives_the_lock_back(tmp_path: Path) -> None:
    first, second = opened(tmp_path / "l"), opened(tmp_path / "l")
    lock(first, wait=False)
    os.close(first)

    lock(second, wait=False)

    os.close(second)


def test_the_holder_writes_the_file_and_anyone_reads_it(tmp_path: Path) -> None:
    path = tmp_path / "daemon.lock"
    held = opened(path)
    lock(held, wait=False)

    os.write(held, b"4242\n")

    assert path.read_text() == "4242\n"
    os.close(held)


def test_a_waiting_lock_is_given_when_the_holder_lets_go(tmp_path: Path) -> None:
    first, second = opened(tmp_path / "l"), opened(tmp_path / "l")
    lock(first, wait=False)
    got: list[float] = []

    def wait_for_it() -> None:
        lock(second)
        got.append(time.monotonic())

    waiter = threading.Thread(target=wait_for_it)
    waiter.start()
    time.sleep(0.2)
    assert got == []
    unlock(first)
    waiter.join(timeout=5)

    assert len(got) == 1
    os.close(first)
    os.close(second)


def test_a_file_object_is_locked_as_its_descriptor_is(tmp_path: Path) -> None:
    other = opened(tmp_path / "l")
    with open(tmp_path / "l", "wb") as handle:
        lock(handle, wait=False)
        with pytest.raises(BlockingIOError):
            lock(other, wait=False)
    lock(other, wait=False)
    os.close(other)
