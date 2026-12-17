import os
from pathlib import Path

import pytest
from tests.system_env import unix_only

from plural.storage.workspace_files import SHOWN_BYTES, NotShown, read_in


@unix_only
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


def test_a_file_named_from_a_folder_below_is_found(tmp_path: Path) -> None:
    below = tmp_path / "cart-api" / "internal"
    below.mkdir(parents=True)
    (below / "basket.go").write_text("package internal\n")
    for asked in ("basket.go", "internal/basket.go", "./internal/basket.go"):
        assert read_in(tmp_path, asked).path == "cart-api/internal/basket.go"
    for asked in ("ternal/basket.go", "other/basket.go", "/basket.go", "cart-api/../basket.go"):
        with pytest.raises(NotShown):
            read_in(tmp_path, asked)


def test_a_name_several_files_have_is_not_guessed(tmp_path: Path) -> None:
    for at, name in enumerate(("old", "new", "node_modules")):
        (tmp_path / name).mkdir()
        (tmp_path / name / "go.mod").write_text(name)
        os.utime(tmp_path / name / "go.mod", (at, at))
    with pytest.raises(NotShown) as refused:
        read_in(tmp_path, "go.mod")
    assert refused.value.code == "several_files"
    assert refused.value.matches == ("new/go.mod", "old/go.mod")
    (tmp_path / "go.mod").write_text("root")
    assert read_in(tmp_path, "go.mod").text == "root"


def test_a_link_below_is_not_followed_out_of_the_folder(tmp_path: Path) -> None:
    (tmp_path / "secret.txt").write_text("no")
    below = tmp_path / "work" / "below"
    below.mkdir(parents=True)
    (below / "secret.txt").symlink_to(tmp_path / "secret.txt")
    with pytest.raises(NotShown, match="no such file"):
        read_in(tmp_path / "work", "secret.txt")
