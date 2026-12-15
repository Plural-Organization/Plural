import os
import stat
import sys
from pathlib import Path

import pytest

from plural.security.private import close, private_dir

pytestmark = pytest.mark.skipif(
    sys.platform == "win32",
    reason="Windows has no file modes: a folder's rights are checked in the Windows run itself",
)


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def test_a_missing_folder_is_made_private_with_the_folders_above_it(tmp_path: Path) -> None:
    target = tmp_path / "plural" / "state" / "sessions"
    before = os.umask(0o022)
    try:
        assert private_dir(target) == target
    finally:
        os.umask(before)
    for folder in (target, target.parent, target.parent.parent):
        assert mode(folder) == 0o700


def test_an_open_folder_of_the_persons_own_is_closed(tmp_path: Path) -> None:
    folder = tmp_path / ".plural"
    folder.mkdir()
    folder.chmod(0o755)
    private_dir(folder)
    assert mode(folder) == 0o700


def test_a_folder_that_is_closed_is_left_alone(tmp_path: Path) -> None:
    folder = tmp_path / "keys"
    folder.mkdir(mode=0o700)
    assert close(folder) is False
    assert mode(folder) == 0o700


def test_a_folder_above_the_one_asked_for_is_not_narrowed(tmp_path: Path) -> None:
    home = tmp_path / "home"
    home.mkdir()
    home.chmod(0o755)
    private_dir(home / ".plural")
    assert mode(home) == 0o755
    assert mode(home / ".plural") == 0o700


def test_permission_bits_other_than_the_closing_ones_are_kept(tmp_path: Path) -> None:
    folder = tmp_path / "shared"
    folder.mkdir()
    folder.chmod(0o775)
    assert close(folder) is True
    assert mode(folder) == 0o700
