"""Git as Plural runs it for itself. A project may have come from somebody else together with its
`.git`, and the config in there names programs for git to run: looking at a project runs none."""

import asyncio
import re
from pathlib import Path
from typing import Final

GIT: Final = (
    "git",
    # Looking never makes a command of the agent or the person wait for the index.
    "--no-optional-locks",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "protocol.ext.allow=never",
    "-c",
    "protocol.file.allow=user",
    # Nobody is there to type a passphrase.
    "-c",
    "commit.gpgsign=false",
)
# Config that makes git run a program or read more config, which no option above turns off. The
# desktop app holds to the same list (desktop/electron/git.ts).
_RUNS: Final = re.compile(
    r"(include|includeif)\..*|filter\..*|merge\..+\.driver|diff\.(external|.+\.(command|textconv))"
    r"|core\.(pager|editor)|pager\..*|sequence\.editor|gpg\.(.+\.)?program",
    re.IGNORECASE | re.DOTALL,
)
# What `git lfs install` writes, word for word: git-lfs itself, not a program the config names.
_LFS: Final = {
    "filter.lfs.clean": "git-lfs clean -- %f",
    "filter.lfs.smudge": "git-lfs smudge -- %f",
    "filter.lfs.process": "git-lfs filter-process",
    "filter.lfs.required": "true",
}


async def git(folder: Path | str, *args: str, timeout: float) -> tuple[int, str, str]:
    """The exit status, what git printed and what it said was wrong. Raises OSError when there is
    no git, and TimeoutError, which is one too."""
    process = await asyncio.create_subprocess_exec(
        *GIT,
        "-C",
        str(folder),
        *args,
        # Never the host's own input: that is its control channel, and on Windows a child
        # cannot even be started with it while the host waits to read from it.
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        out, err = await asyncio.wait_for(process.communicate(), timeout)
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    status = process.returncode or 0
    return status, out.decode(errors="replace").strip(), err.decode(errors="replace").strip()


async def programs(folder: Path | str, *, timeout: float) -> list[str]:
    """The keys of the repository's own config that make git run a program. None where git cannot
    read that config: it does nothing else there either."""
    found: dict[str, None] = {}
    for own in ("--local", "--worktree"):
        _, out, _ = await git(folder, "config", "-z", own, "--get-regexp", ".", timeout=timeout)
        for setting in out.split("\0"):
            key, _, value = setting.partition("\n")
            if _RUNS.fullmatch(key) and _LFS.get(key) != value:
                found[key] = None
    return list(found)
