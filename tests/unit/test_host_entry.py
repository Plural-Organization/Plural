import importlib
import importlib.util
import os
import subprocess
import sys
from importlib import resources
from pathlib import Path
from types import ModuleType
from typing import cast

import pytest

from plural.agent.tools.core.search import FROZEN_FLAG


def host_entry() -> ModuleType:
    path = Path(__file__).parents[2] / "scripts" / "host_entry.py"
    spec = importlib.util.spec_from_file_location("host_entry", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_host_entry() -> tuple[tuple[str, ...], tuple[tuple[str, str], ...]]:
    module = host_entry()
    names = cast("tuple[str, ...]", module.SELFTEST_MODULES)
    data = cast("tuple[tuple[str, str], ...]", module.SELFTEST_DATA)
    return names, data


def test_every_file_the_frozen_host_checks_for_exists_in_the_source() -> None:
    # The frozen host lists its data files by hand; a moved file would pass every source test and
    # only go missing from the built binary.
    modules, data = load_host_entry()
    for module in modules:
        importlib.import_module(module)
    for package, name in data:
        assert resources.files(package).joinpath(name).is_file(), f"{package}/{name}"


def test_the_frozen_host_knows_the_word_that_makes_it_the_search() -> None:
    entry = Path(__file__).parents[2] / "scripts" / "host_entry.py"
    assert f'sys.argv[1:] == ["{FROZEN_FLAG}"]' in entry.read_text(encoding="utf-8")


@pytest.mark.parametrize(
    ("frozen", "before", "after"),
    [
        (True, None, None),
        (True, "/opt/cuda/lib", "/opt/cuda/lib"),
        (False, None, "/bundle"),
    ],
)
def test_programs_the_frozen_host_starts_load_the_systems_libraries(
    monkeypatch: pytest.MonkeyPatch, frozen: bool, before: str | None, after: str | None
) -> None:
    monkeypatch.setattr("sys.frozen", frozen, raising=False)
    monkeypatch.setenv("LD_LIBRARY_PATH", "/bundle")
    monkeypatch.delenv("LD_LIBRARY_PATH_ORIG", raising=False)
    if before is not None:
        monkeypatch.setenv("LD_LIBRARY_PATH_ORIG", before)
    host_entry().give_back_library_path()
    assert os.environ.get("LD_LIBRARY_PATH") == after


@pytest.mark.skipif(sys.platform != "linux", reason="only there a program gets the app's files")
@pytest.mark.parametrize(("word", "kept"), [("daemon", False), ("warm", True)])
def test_the_frozen_daemon_lets_go_of_the_files_of_the_app_that_started_it(
    word: str, kept: bool
) -> None:
    entry = Path(__file__).parents[2] / "scripts" / "host_entry.py"
    code = (
        "import importlib.util, os, sys\n"
        "fd = os.dup(0)\n"
        f"spec = importlib.util.spec_from_file_location('host_entry', {str(entry)!r})\n"
        "module = importlib.util.module_from_spec(spec)\n"
        "spec.loader.exec_module(module)\n"
        f"sys.argv = ['plural', {word!r}, '--port', '1']\n"
        "module.let_go_of_the_apps_files()\n"
        "print(os.path.exists(f'/proc/self/fd/{fd}'))\n"
    )
    ran = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert ran.stdout.strip() == str(kept)
