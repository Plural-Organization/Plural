from pathlib import Path

import pytest

from plural.security import service_time


@pytest.fixture(autouse=True)
def isolated_home(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> Path:
    home = tmp_path_factory.mktemp("home")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("PLURAL_BROWSER", "off")
    monkeypatch.setenv("PLURAL_MODEL_REGISTRY", "false")
    monkeypatch.delenv("CODEX_HOME", raising=False)
    return home


@pytest.fixture(autouse=True)
def no_time_heard_before(monkeypatch: pytest.MonkeyPatch) -> None:
    """A test's server may get the port, and so the address, an earlier test's had."""
    monkeypatch.setattr(service_time, "_began", {})
