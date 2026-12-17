"""Finding a program by its name, on every system Plural runs on.

`shutil.which` on Windows looks in the current folder before PATH. For the host that folder is
the workspace, so a `claude.cmd`, a `uv.exe` or a `plural.exe` that came with a repository, or
that a guest's run wrote, would be started as the person's own. Here only a folder PATH names
in full is looked in.
"""

import os
import shutil
import sys
from pathlib import Path
from typing import Final

_PROGRAMS: Final = (".exe", ".com", ".cmd", ".bat")


def find(binary: str, *, path: str | None = None, windows: bool | None = None) -> str | None:
    """The program of this name in a folder PATH names in full, or None."""
    if not (sys.platform == "win32" if windows is None else windows):
        return shutil.which(binary) if path is None else shutil.which(binary, path=path)
    folders = (os.environ.get("PATH", "") if path is None else path).split(os.pathsep)
    names = (
        [binary] if Path(binary).suffix.lower() in _PROGRAMS else [binary + e for e in _PROGRAMS]
    )
    for folder in folders:
        # Not the current folder, and not a folder named from it: that is the workspace.
        if not folder or not Path(folder).is_absolute():
            continue
        for name in names:
            if (found := Path(folder) / name).is_file():
                return str(found)
    return None
