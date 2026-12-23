from pathlib import Path

import pytest

from plural.daemon.rooms import host_command
from plural.host.system import computer_user


def test_a_program_and_the_words_before_its_arguments_are_split(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PLURAL_HOST_CMD", "uv run  plural")

    assert host_command() == ["uv", "run", "plural"]


def test_a_path_with_a_space_in_it_is_one_program_when_a_file_is_there(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    installed = tmp_path / "Program Files" / "Plural" / "plural.exe"
    installed.parent.mkdir(parents=True)
    installed.write_bytes(b"")
    monkeypatch.setenv("PLURAL_HOST_CMD", f" {installed} ")

    assert host_command() == [str(installed)]


@pytest.mark.parametrize("error", [KeyError, OSError])
def test_a_user_with_no_name_is_called_the_host(
    monkeypatch: pytest.MonkeyPatch, error: type[Exception]
) -> None:
    def nameless() -> str:
        raise error("getpwuid(): uid not found: 1234")

    monkeypatch.setattr("getpass.getuser", nameless)
    assert computer_user() == "host"
