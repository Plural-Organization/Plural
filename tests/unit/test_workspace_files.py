from pathlib import Path

import pytest

from plural.storage.workspace_files import SHOWN_BYTES, NotShown, read_in


def test_a_file_of_the_folder_is_shown(tmp_path: Path) -> None:
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "a.py").write_text("print(1)\n")
    shown = read_in(tmp_path, "src/a.py")
    assert (shown.path, shown.text, shown.truncated) == ("src/a.py", "print(1)\n", False)
    assert read_in(tmp_path, str(tmp_path / "src" / "a.py")).path == "src/a.py"


@pytest.mark.parametrize("asked", ["../outside.txt", "/etc/hosts", "link/secret.txt", ""])
def test_nothing_outside_the_folder_is_shown(tmp_path: Path, asked: str) -> None:
    folder = tmp_path / "work"
    folder.mkdir()
    (tmp_path / "outside.txt").write_text("no")
    (tmp_path / "secret").mkdir()
    (tmp_path / "secret" / "secret.txt").write_text("no")
    (folder / "link").symlink_to(tmp_path / "secret")
    with pytest.raises(NotShown):
        read_in(folder, asked)


def test_binary_and_missing_files_are_refused_and_big_ones_cut(tmp_path: Path) -> None:
    (tmp_path / "a.bin").write_bytes(b"\0\1\2")
    (tmp_path / "big.txt").write_text("x" * (SHOWN_BYTES + 10))
    with pytest.raises(NotShown, match="not text"):
        read_in(tmp_path, "a.bin")
    with pytest.raises(NotShown):
        read_in(tmp_path, "nope.txt")
    big = read_in(tmp_path, "big.txt")
    assert big.truncated
    assert len(big.text) == SHOWN_BYTES
