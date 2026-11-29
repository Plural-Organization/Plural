from pathlib import Path

import pytest


@pytest.fixture(autouse=True)
def isolated_home(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> Path:
    home = tmp_path_factory.mktemp("home")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("PLURAL_BROWSER", "off")
    # Most tests script the plain file tools; code mode's own tests turn it on.
    monkeypatch.setenv("PLURAL_CODE_MODE", "0")
    return home
