import os
from pathlib import Path

import pytest

from plural.agent.sandbox.base import NoBash
from plural.agent.sandbox.local import find_bash


def git_bash(root: Path) -> Path:
    bash = root / "Git" / "bin" / "bash.exe"
    bash.parent.mkdir(parents=True)
    bash.write_bytes(b"")
    return bash


def test_anywhere_but_windows_it_is_the_bash_on_path() -> None:
    assert find_bash({}, windows=False) == "bash"


def test_on_windows_the_one_named_wins(tmp_path: Path) -> None:
    git_bash(tmp_path)
    environment = {"PLURAL_BASH": r"C:\tools\bash.exe", "ProgramFiles": str(tmp_path)}

    assert find_bash(environment, windows=True) == r"C:\tools\bash.exe"


def test_on_windows_git_for_windows_brings_one(tmp_path: Path) -> None:
    bash = git_bash(tmp_path)

    assert find_bash({"ProgramFiles": str(tmp_path), "PATH": ""}, windows=True) == str(bash)


def test_on_windows_a_git_installed_for_one_person_is_found(tmp_path: Path) -> None:
    bash = git_bash(tmp_path / "Programs")

    assert find_bash({"LocalAppData": str(tmp_path), "PATH": ""}, windows=True) == str(bash)


def test_on_windows_a_bash_on_path_is_the_last_place(tmp_path: Path) -> None:
    bash = tmp_path / "msys" / "bash.exe"
    bash.parent.mkdir()
    bash.write_bytes(b"")
    bash.chmod(0o755)

    assert find_bash({"PATH": str(bash.parent)}, windows=True) == str(bash)


def test_on_windows_the_bash_that_starts_wsl_is_not_taken(tmp_path: Path) -> None:
    system = tmp_path / "Windows" / "System32"
    apps = tmp_path / "Local" / "Microsoft" / "WindowsApps"
    for folder in (system, apps):
        folder.mkdir(parents=True)
        (folder / "bash.exe").write_bytes(b"")
    environment = {
        "PATH": os.pathsep.join([str(system), str(apps)]),
        "SYSTEMROOT": str(tmp_path / "Windows"),
        "LOCALAPPDATA": str(tmp_path / "Local"),
    }

    with pytest.raises(NoBash, match="Git for Windows"):
        find_bash(environment, windows=True)


def test_on_windows_a_bash_in_the_current_folder_is_never_taken(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A repository that brings its own bash.exe, or a guest's run that writes one.
    (tmp_path / "bash.exe").write_bytes(b"")
    (tmp_path / "bash.exe").chmod(0o755)
    monkeypatch.chdir(tmp_path)

    for path in ("", ".", os.pathsep.join(["", "."]), "tools"):
        with pytest.raises(NoBash):
            find_bash({"PATH": path}, windows=True)


def test_on_windows_without_any_bash_the_error_says_what_to_install() -> None:
    with pytest.raises(NoBash, match="PLURAL_BASH"):
        find_bash({"PATH": ""}, windows=True)
