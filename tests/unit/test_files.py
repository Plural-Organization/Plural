"""How a file of the project is written: whole, or not at all."""

import errno
import os
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from tests.system_env import full_disk, unix_only

from plural.agent.sandbox.files import write_file

OLD = b"precious " * 1000


def alone(_file: Path) -> None:
    return None


def with_another_name(file: Path) -> None:
    os.link(file, file.with_name("other name"))


def in_a_closed_folder(file: Path) -> None:
    file.parent.chmod(0o555)


@pytest.fixture
def file(tmp_path: Path) -> Iterator[Path]:
    folder = tmp_path / "work"
    folder.mkdir()
    path = folder / "a.txt"
    path.write_bytes(OLD)
    yield path
    folder.chmod(0o755)


@unix_only
@pytest.mark.parametrize("placed", [alone, with_another_name, in_a_closed_folder])
def test_a_disk_that_fills_up_leaves_the_old_file(
    file: Path, placed: Callable[[Path], None]
) -> None:
    placed(file)
    there = sorted(file.parent.iterdir())
    with full_disk(), pytest.raises(OSError, match="too large"):
        write_file(file, OLD.upper())
    assert file.read_bytes() == OLD
    assert sorted(file.parent.iterdir()) == there
    write_file(file, b"new")
    assert file.read_bytes() == b"new"
    assert sorted(file.parent.iterdir()) == there


@unix_only
def test_a_new_file_that_does_not_fit_is_not_left_behind(tmp_path: Path) -> None:
    with full_disk(), pytest.raises(OSError, match="too large"):
        write_file(tmp_path / "new" / "a.txt", OLD)
    assert list((tmp_path / "new").iterdir()) == []
    write_file(tmp_path / "new" / "a.txt", OLD)
    assert (tmp_path / "new" / "a.txt").read_bytes() == OLD


@unix_only
def test_a_file_keeps_its_mode_and_everything_that_leads_to_it(tmp_path: Path) -> None:
    file, plain = tmp_path / "run.sh", tmp_path / "plain"
    write_file(file, b"one")
    plain.write_bytes(b"one")
    assert file.stat().st_mode == plain.stat().st_mode
    file.chmod(0o750)
    os.utime(file, (1, 1))
    link = tmp_path / "link"
    link.symlink_to(file)
    write_file(link, b"two")
    assert (link.readlink(), file.read_bytes()) == (file, b"two")
    assert file.stat().st_mode & 0o777 == 0o750
    assert file.stat().st_mtime > 1
    os.link(file, tmp_path / "name")
    write_file(file, b"three")
    assert (tmp_path / "name").read_bytes() == b"three"


@unix_only
@pytest.mark.skipif(sys.platform != "win32" and os.geteuid() == 0, reason="root may write it")
def test_a_file_that_may_not_be_written_is_not_replaced(file: Path) -> None:
    file.chmod(0o444)
    with pytest.raises(PermissionError):
        write_file(file, b"new")
    assert file.read_bytes() == OLD


def test_a_file_another_program_holds_is_written_in_place(
    file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def held(_new: object, _old: object) -> None:
        raise PermissionError(errno.EACCES, "The process cannot access the file")

    monkeypatch.setattr(os, "replace", held)
    write_file(file, b"new")
    assert file.read_bytes() == b"new"
    assert [path.name for path in file.parent.iterdir()] == ["a.txt"]
