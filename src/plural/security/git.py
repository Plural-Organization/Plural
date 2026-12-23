"""Git as Plural runs it for itself. A project may have come from somebody else together with its
`.git`, and the config in there names programs for git to run: looking at a project runs none."""

import asyncio
import os
import re
from pathlib import Path
from typing import Final

from plural.security.paths import real_path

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


def _keys(*patterns: str) -> re.Pattern[str]:
    return re.compile("|".join(patterns), re.IGNORECASE | re.DOTALL)


# Config that makes git run a program or read more config, which no option above turns off. The
# desktop app holds to the same list (desktop/electron/git.ts). First what already looking at the
# files runs...
_LOOKS: Final = _keys(
    r"(include|includeif)\..*",
    r"filter\..*",
    r"diff\.(external|.+\.(command|textconv))",
    r"hook\..+\.command",
    r"lfs\.(.+\.)?standalonetransferagent|lfs\.(customtransfer|extension)\..*",
)
# ...then what a change runs...
_CHANGES: Final = _keys(
    r"merge\..+\.driver",
    r"core\.(pager|editor)|pager\..*|sequence\.editor",
    r"gpg\.(.+\.)?(program|defaultkeycommand)",
    r"gc\.recentobjectshook",
)
# ...and what reaching a remote runs. A partial clone does that by itself, for the files it lacks.
_PARTIAL: Final = _keys(r"extensions\.partialclone|remote\..+\.(promisor|partialclonefilter)")
_REMOTE: Final = _keys(
    r"core\.(sshcommand|askpass|gitproxy|alternaterefscommand)",
    r"credential\.(.+\.)?helper",
    r"remote\..+\.(uploadpack|receivepack|vcs)",
    r"protocol\..*",
)
_BOOLEAN: Final = {"", "true", "false", "yes", "no", "on", "off", "1", "0"}
# What `git lfs install` writes, word for word: git-lfs itself, not a program the config names.
_LFS: Final = {
    "filter.lfs.clean": "git-lfs clean -- %f",
    "filter.lfs.smudge": "git-lfs smudge -- %f",
    "filter.lfs.process": "git-lfs filter-process",
    "filter.lfs.required": "true",
}


async def git(
    folder: Path | str, *args: str, timeout: float, remote: bool = False
) -> tuple[int, str, str]:
    """The exit status, what git printed and what it said was wrong. Raises OSError when there is
    no git, and TimeoutError, which is one too. With `remote` it reaches one with the person's own
    sign-in, and fails where git or ssh would ask for a password on the terminal."""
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
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0"} if remote else None,
        # Out of the terminal's session ssh has none to ask on.
        start_new_session=remote,
    )
    try:
        out, err = await asyncio.wait_for(process.communicate(), timeout)
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    status = process.returncode or 0
    return status, out.decode(errors="replace").strip(), err.decode(errors="replace").strip()


async def _config(folder: Path | str, timeout: float) -> list[tuple[str, str]]:
    """What the repository's own config sets. Nothing where git cannot read that config: it does
    nothing else there either."""
    found: list[tuple[str, str]] = []
    for own in ("--local", "--worktree"):
        _, out, _ = await git(folder, "config", "-z", own, "--get-regexp", ".", timeout=timeout)
        for setting in out.split("\0"):
            key, _, value = setting.partition("\n")
            if key and _LFS.get(key) != value:
                found.append((key, value))
    return found


def _matching(config: list[tuple[str, str]], *kinds: re.Pattern[str]) -> list[str]:
    if any(_PARTIAL.fullmatch(key) for key, _ in config):
        kinds = (*kinds, _REMOTE)
    return list(dict.fromkeys(k for k, _ in config if any(kind.fullmatch(k) for kind in kinds)))


async def programs(folder: Path | str, *, timeout: float, remote: bool = False) -> list[str]:
    """The keys of the repository's own config that make this git run a program; with `remote`,
    also when it reaches one."""
    kinds = (_LOOKS, _CHANGES, _REMOTE) if remote else (_LOOKS, _CHANGES)
    return _matching(await _config(folder, timeout), *kinds)


async def programs_on_sight(folder: Path, *, timeout: float) -> list[str]:
    """What a plain `git status` or `git diff` in the folder would run besides git, without the
    options above: keys of the repository's config and of its submodules', and its hook."""
    found: dict[str, None] = {}
    waiting, seen = [folder], set[Path]()
    while waiting:
        place = real_path(waiting.pop())
        if place in seen:
            continue
        seen.add(place)
        config = await _config(place, timeout)
        found.update(dict.fromkeys(_matching(config, _LOOKS)))
        for key, value in config:
            if key == "core.fsmonitor" and value.strip().casefold() not in _BOOLEAN:
                found[key] = None
        status, top, _ = await git(place, "rev-parse", "--show-toplevel", timeout=timeout)
        if status != 0:
            continue
        if not place.is_relative_to(real_path(Path(top))):
            found["core.worktree"] = None
            continue
        if await _has_index_hook(place, Path(top), timeout):
            found["post-index-change"] = None
        _, listed, _ = await git(top, "ls-files", "-z", "--stage", timeout=timeout)
        for entry in listed.split("\0"):
            facts, _, path = entry.partition("\t")
            if not facts.startswith("160000 "):
                continue
            if "\ufffd" in path:  # not a name that can be opened here, so not one to vouch for
                found[f"submodule {path}"] = None
            else:
                waiting.append(Path(top, path))
    return list(found)


async def _has_index_hook(place: Path, top: Path, timeout: float) -> bool:
    """Whether the hook is there that git calls when looking renews the index. Our own git has its
    hooks turned off, so where the repository keeps them is asked in two steps."""
    _, named, _ = await git(
        place, "config", "--local", "--type=path", "--get", "core.hooksPath", timeout=timeout
    )
    # The file's name keeps the end of the folder's from being stripped with the line's.
    _, inside, _ = await git(
        place, "rev-parse", "--path-format=absolute", "--git-path", "objects/x", timeout=timeout
    )
    hooks = top / named if named else Path(inside).parent.parent / "hooks"
    return (hooks / "post-index-change").exists()
