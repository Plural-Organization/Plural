import os
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from pathlib import Path

import pytest
from tests.system_env import full_disk, unix_only

from plural.storage import workspace_files
from plural.storage.workspace_files import SHOWN_BYTES, NotShown, read_in, write_in


@unix_only
def test_a_file_of_the_folder_is_shown(tmp_path: Path) -> None:
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "a.py").write_text("print(1)\n")
    shown = read_in(tmp_path, "src/a.py")
    assert (shown.path, shown.text, shown.truncated) == ("src/a.py", "print(1)\n", False)
    assert read_in(tmp_path, str(tmp_path / "src" / "a.py")).path == "src/a.py"


def test_a_file_outside_the_folder_is_shown_and_not_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    folder, other = tmp_path / "Downloads", tmp_path / "Other files"
    folder.mkdir()
    other.mkdir()
    file = other / "notes.md"
    file.write_text("here")
    (folder / "link").symlink_to(other)
    for asked in ("../Other files/notes.md", str(file), "~/Other files/notes.md", "link/notes.md"):
        shown = read_in(folder, asked)
        assert (shown.path, shown.text, shown.version) == (file.resolve().as_posix(), "here", None)
    with pytest.raises(NotShown) as refused:
        write_in(folder, str(file), "changed", "0" * 64)
    assert refused.value.code == "outside"
    assert file.read_text() == "here"


def test_what_is_protected_is_not_shown_outside_the_folder_either(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    folder = tmp_path / "work"
    for name in ("work", ".ssh", "other"):
        (tmp_path / name).mkdir()
    (tmp_path / ".ssh" / "config").write_text("no")
    (tmp_path / "other" / ".env").write_text("A=1")
    (folder / "link").symlink_to(tmp_path / ".ssh")
    for asked in ("~/.ssh/config", "../other/.env", "link/config"):
        with pytest.raises(NotShown) as refused:
            read_in(folder, asked)
        assert refused.value.code == "protected"
    with pytest.raises(NotShown) as refused:
        read_in(folder, "")
    assert refused.value.code == "bad_path"


def test_a_file_that_is_not_text_says_where_it_is(tmp_path: Path) -> None:
    (tmp_path / "below").mkdir()
    file = tmp_path / "below" / "report.pdf"
    file.write_bytes(b"%PDF-1.7\n" + b"text " * 4000)
    with pytest.raises(NotShown) as refused:
        read_in(tmp_path, "report.pdf")
    assert (refused.value.code, refused.value.path) == ("binary", str(file.resolve()))


def test_a_name_a_mac_writes_with_other_characters_is_found(tmp_path: Path) -> None:
    (tmp_path / "Shot at 10.41\u202fPM.txt").write_text("shot")
    (tmp_path / "Мои\u0306.txt").write_text("mine")
    assert read_in(tmp_path, "Shot at 10.41 PM.txt").text == "shot"
    assert read_in(tmp_path, str(tmp_path / "Мой.txt")).text == "mine"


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


@unix_only
def test_a_shown_file_is_changed_where_it_is(tmp_path: Path) -> None:
    script = tmp_path / "run.sh"
    script.write_bytes("echo é\r\n".encode())
    script.chmod(0o755)
    (tmp_path / "link.sh").symlink_to(script)
    shown = read_in(tmp_path, "link.sh")
    assert shown.version is not None
    version = write_in(tmp_path, shown.path, "echo ü\r\n", shown.version)
    assert script.read_bytes() == "echo ü\r\n".encode()
    assert script.stat().st_mode & 0o777 == 0o755
    assert (tmp_path / "link.sh").is_symlink()
    assert read_in(tmp_path, "run.sh").version == version


@unix_only
def test_a_change_the_disk_has_no_room_for_leaves_the_file(tmp_path: Path) -> None:
    (tmp_path / "a.md").write_text("old\n" * 2000)
    shown = read_in(tmp_path, "a.md")
    assert shown.version is not None
    with full_disk(), pytest.raises(OSError, match="too large"):
        write_in(tmp_path, "a.md", "new\n" * 2000, shown.version)
    assert read_in(tmp_path, "a.md") == shown


def test_a_file_changed_since_it_was_shown_is_left_alone(tmp_path: Path) -> None:
    file = tmp_path / "a.go"
    file.write_text("package a\n")
    shown = read_in(tmp_path, "a.go")
    assert shown.version is not None
    file.write_text("package b\n")
    with pytest.raises(NotShown) as refused:
        write_in(tmp_path, "a.go", "package c\n", shown.version)
    assert refused.value.code == "file_changed"
    assert file.read_text() == "package b\n"


def test_only_a_shown_file_can_be_changed(tmp_path: Path) -> None:
    folder = tmp_path / "work"
    (folder / "below").mkdir(parents=True)
    (tmp_path / "outside.txt").write_text("no")
    (folder / "link.txt").symlink_to(tmp_path / "outside.txt")
    (folder / ".env").write_text("A=1")
    (folder / "below" / "a.py").write_text("x")
    # Not looked for by name either: a change goes to the path the file was shown under.
    refusals = {
        "../outside.txt": "outside",
        "link.txt": "outside",
        ".env": "protected",
        "a.py": "no_file",
        "new.py": "no_file",
        "": "bad_path",
    }
    for path, code in refusals.items():
        with pytest.raises(NotShown) as refused:
            write_in(folder, path, "yes", "0" * 64)
        assert refused.value.code == code
    assert (tmp_path / "outside.txt").read_text() == "no"
    assert (folder / ".env").read_text() == "A=1"
    assert not (folder / "new.py").exists()


def test_a_file_a_change_would_damage_has_no_version(tmp_path: Path) -> None:
    (tmp_path / "big.txt").write_text("x" * (SHOWN_BYTES + 1))
    (tmp_path / "old.txt").write_bytes(b"caf\xe9\n")
    assert read_in(tmp_path, "big.txt").version is None
    assert read_in(tmp_path, "old.txt").version is None


def test_of_two_that_save_one_version_at_once_the_second_is_told(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "a.md").write_text("old")
    version = read_in(tmp_path, "a.md").version
    assert version is not None
    write, both = workspace_files.write_file, threading.Barrier(2)

    def slowly(path: Path, data: bytes) -> None:
        # Where the other one would be let in, if it could.
        with suppress(threading.BrokenBarrierError):
            both.wait(0.3)
        write(path, data)

    def save(text: str) -> str:
        try:
            write_in(tmp_path, "a.md", text, version)
        except NotShown as refused:
            return refused.code
        return "saved"

    monkeypatch.setattr(workspace_files, "write_file", slowly)
    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(save, ("one", "two"))) == ["file_changed", "saved"]
