from pathlib import Path

import pytest
from typer.testing import CliRunner

from plural.cli.main import app
from plural.daemon.remote.store import RemoteStore, RemoteStoreError


def run(*args: str) -> tuple[int, str]:
    result = CliRunner().invoke(app, ["remote", *args])
    return result.exit_code, result.output


def test_remote_access_is_set_up_from_a_terminal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PLURAL_DATA_DIR", str(tmp_path / "data"))
    project = tmp_path / "app"
    project.mkdir()
    assert "off" in run("status")[1]
    assert run("on")[0] == 0
    assert run("allow", str(project))[0] == 0
    store = RemoteStore(tmp_path / "data")
    store.add_device("k" * 43, "phone")
    state = store.load()
    assert state.enabled
    assert [p.path for p in state.projects] == [str(project.resolve())]
    assert run("revoke", "kkkk")[0] == 0
    assert run("revoke", "phone")[0] == 1
    assert run("forget", str(project))[0] == 0
    assert run("off")[0] == 0
    state = store.load()
    assert (state.enabled, state.projects, state.devices) == (False, (), ())


def test_pairing_needs_a_linked_computer(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PLURAL_DATA_DIR", str(tmp_path / "data"))
    code, said = run("pair")
    assert code == 1
    assert "plural login" in said


@pytest.mark.parametrize("folder", ["home/me", "home", "."])
def test_the_whole_home_folder_is_not_a_project(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, folder: str
) -> None:
    (tmp_path / "home" / "me").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(tmp_path / "home" / "me"))
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "home" / "me"))
    with pytest.raises(RemoteStoreError, match="home folder"):
        RemoteStore(tmp_path / "data").allow(tmp_path / folder)


def test_a_damaged_state_is_not_read_as_empty(tmp_path: Path) -> None:
    store = RemoteStore(tmp_path)
    store.set_enabled(True)
    (tmp_path / "remote" / "state.json").write_text("{")
    with pytest.raises(RemoteStoreError):
        store.set_enabled(False)


def test_a_handshake_key_has_one_spelling() -> None:
    from pydantic import ValidationError

    from plural.protocol.remote import RemoteHello

    key = "A" * 42 + "A"
    RemoteHello(device=key, ephemeral=key)
    # Padding, a stray newline, or unused low bits would decode to the same key as other text.
    for spelling in (key + "=", key[:-1] + "\n", "A" * 42 + "B"):
        with pytest.raises(ValidationError):
            RemoteHello(device=spelling, ephemeral=key)
