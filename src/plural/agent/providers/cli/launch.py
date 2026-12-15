"""Finding an agent's command-line program and starting it, on every system Plural runs on.

Two things are different on Windows, and both are ways for text someone else wrote to become
a command:

- A program is looked for in the current folder before PATH. The current folder is the
  workspace, so a `claude.cmd` that came with a repository would be run as the person's agent.
- Programs installed with npm are `.cmd` files. Windows runs one through `cmd.exe`, which reads
  the arguments again as a command line: a prompt or a system prompt passed as an argument
  could close its quotes and run something. Such a file is never started. It is read for the
  script it would run, and `node` is started on that script, with the arguments as they are.
"""

import re
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Final

from plural.security.programs import find

# What npm's launcher for a package's program names: the script, beside the launcher.
_SHIM_SCRIPT: Final = re.compile(r'"%(?:~)?dp0%?\\([^"%]+\.(?:c|m)?js)"', re.IGNORECASE)
_BATCH: Final = (".cmd", ".bat")


class CannotStart(Exception):
    """A program that is there but cannot be started safely; the message says why."""


def command(
    program: str,
    *,
    environment: Mapping[str, str] | None = None,
    windows: bool | None = None,
) -> list[str]:
    """What to start for a program `find` gave: itself, or `node` and the script an npm
    launcher would run. Raises `CannotStart` for a batch file that is anything else."""
    if not (sys.platform == "win32" if windows is None else windows):
        return [program]
    shim = Path(program)
    if shim.suffix.lower() not in _BATCH:
        return [program]
    try:
        text = shim.read_text(encoding="utf-8", errors="replace")
    except OSError as error:
        raise CannotStart(f"{program} cannot be read: {error}") from error
    named = _SHIM_SCRIPT.search(text)
    parts = named.group(1).split("\\") if named else []
    # A script beside the launcher, never one reached by going up from it.
    script = shim.parent.joinpath(*parts) if parts and ".." not in parts else None
    if script is None or not script.is_file():
        raise CannotStart(
            f"{program} is a batch file Plural cannot start safely: Windows would read the "
            "prompt as part of a command. Install the program's own .exe, or its npm package."
        )
    beside = shim.parent / "node.exe"
    path = None if environment is None else environment.get("PATH", "")
    node = str(beside) if beside.is_file() else find("node", path=path, windows=True)
    if node is None:
        raise CannotStart(f"{program} needs Node.js, and no node.exe is on PATH")
    return [node, str(script)]
