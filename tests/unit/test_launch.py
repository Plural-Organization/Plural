import os
from pathlib import Path

import pytest

from plural.agent.providers.cli.launch import CannotStart, command
from plural.security.programs import find

# What npm writes for a package's program on Windows.
NPM_SHIM = r"""@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\SCRIPT" %*
""".replace("SCRIPT", r"node_modules\@anthropic-ai\claude-code\cli.js")


def npm_install(folder: Path, *, node_beside: bool = False) -> Path:
    script = folder / "node_modules" / "@anthropic-ai" / "claude-code" / "cli.js"
    script.parent.mkdir(parents=True)
    script.write_text("// the program\n")
    shim = folder / "claude.cmd"
    shim.write_text(NPM_SHIM)
    if node_beside:
        (folder / "node.exe").write_bytes(b"")
    return shim


def test_on_windows_a_program_is_found_only_in_a_folder_path_names_in_full(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tools = tmp_path / "tools"
    tools.mkdir()
    (tools / "claude.exe").write_bytes(b"")
    # A repository that brings its own, or a guest's run that wrote one.
    (tmp_path / "claude.cmd").write_text("@echo taken over\n")
    monkeypatch.chdir(tmp_path)

    assert find("claude", path=str(tools), windows=True) == str(tools / "claude.exe")
    for path in ("", ".", os.pathsep.join(["", ".", "tools"])):
        assert find("claude", path=path, windows=True) is None


def test_on_windows_the_program_installed_first_on_path_is_taken(tmp_path: Path) -> None:
    first, second = tmp_path / "a", tmp_path / "b"
    for folder in (first, second):
        folder.mkdir()
    (first / "codex.cmd").write_text("")
    (second / "codex.exe").write_bytes(b"")

    found = find("codex", path=os.pathsep.join([str(first), str(second)]), windows=True)

    assert found == str(first / "codex.cmd")


def test_a_program_of_its_own_is_started_as_it_is(tmp_path: Path) -> None:
    program = str(tmp_path / "codex.exe")

    assert command(program, windows=True) == [program]
    assert command("/usr/local/bin/claude", windows=False) == ["/usr/local/bin/claude"]
    # Anywhere but Windows a name ending in .cmd is a program like any other.
    assert command("/opt/tools/claude.cmd", windows=False) == ["/opt/tools/claude.cmd"]


def test_an_npm_launcher_is_started_as_node_and_its_script(tmp_path: Path) -> None:
    shim = npm_install(tmp_path, node_beside=True)

    started = command(str(shim), windows=True)

    script = tmp_path / "node_modules" / "@anthropic-ai" / "claude-code" / "cli.js"
    assert started == [str(tmp_path / "node.exe"), str(script)]
    # Never the batch file: cmd.exe would read a prompt among the arguments as a command.
    assert not any(part.endswith((".cmd", ".bat")) for part in started)


def test_an_npm_launcher_takes_node_from_path_when_none_is_beside_it(tmp_path: Path) -> None:
    shim = npm_install(tmp_path / "npm")
    node = tmp_path / "nodejs"
    node.mkdir()
    (node / "node.exe").write_bytes(b"")

    started = command(str(shim), environment={"PATH": str(node)}, windows=True)

    assert started[0] == str(node / "node.exe")


def test_an_npm_launcher_without_node_says_so(tmp_path: Path) -> None:
    shim = npm_install(tmp_path)

    with pytest.raises(CannotStart, match=r"Node\.js"):
        command(str(shim), environment={"PATH": ""}, windows=True)


@pytest.mark.parametrize(
    "text",
    [
        "@echo off\r\nstart calc.exe\r\n",
        '@"%~dp0\\tool.exe" %*\r\n',
        NPM_SHIM.replace("cli.js", "missing.js"),
        NPM_SHIM.replace(r"%dp0%\node_modules", r"%dp0%\..\..\elsewhere"),
    ],
)
def test_any_other_batch_file_is_not_started(tmp_path: Path, text: str) -> None:
    npm_install(tmp_path, node_beside=True)
    other = tmp_path / "other.cmd"
    other.write_text(text)

    with pytest.raises(CannotStart, match="batch file"):
        command(str(other), windows=True)
