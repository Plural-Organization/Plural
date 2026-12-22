from pathlib import Path

import pytest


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
