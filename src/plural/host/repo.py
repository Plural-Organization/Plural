from dataclasses import dataclass
from pathlib import Path
from typing import Final
from urllib.parse import urlsplit

from plural.security.git import git, programs

TIMEOUT_S: Final = 5.0


@dataclass(frozen=True, slots=True)
class RepoFacts:
    name: str
    branch: str | None
    repo_id: str | None = None
    prefix: str = ""


async def _git(root: Path, *args: str) -> str | None:
    try:
        status, out, _ = await git(root, *args, timeout=TIMEOUT_S)
    except OSError:
        return None
    return out if status == 0 and out else None


async def git_head(root: Path) -> str | None:
    return await _git(root, "rev-parse", "--short", "HEAD")


async def git_dirty(root: Path) -> int | None:
    try:
        if await programs(root, timeout=TIMEOUT_S):
            return None
    except OSError:
        return None
    # A submodule has a config of its own, so git does not look at the files in one.
    status = await _git(root, "status", "--porcelain", "--ignore-submodules=dirty")
    if status is None:
        return None
    return len([line for line in status.splitlines() if line.strip()])


async def git_branch(root: Path) -> str | None:
    branch = await _git(root, "rev-parse", "--abbrev-ref", "HEAD")
    if branch is None:
        return None
    return "detached HEAD" if branch == "HEAD" else branch


def name_from_remote(remote: str) -> str | None:
    tail = urlsplit(remote).path if "://" in remote else remote.rsplit(":", 1)[-1]
    name = tail.rstrip("/").rsplit("/", 1)[-1].removesuffix(".git")
    return name or None


def repo_id_from_remote(remote: str) -> str | None:
    if "://" in remote:
        parts = urlsplit(remote)
        host, path = (parts.hostname or "").lower(), parts.path
    elif ":" in remote and "@" in remote.split(":", 1)[0]:
        host, path = remote.split("@", 1)[1].split(":", 1)
        host = host.lower()
        path = "/" + path
    else:
        return None
    path = path.strip("/").removesuffix(".git").lower()
    return f"{host}/{path}" if host and path else None


async def repo_facts(root: Path) -> RepoFacts:
    remote = await _git(root, "config", "--get", "remote.origin.url")
    name = name_from_remote(remote) if remote else None
    prefix = await _git(root, "rev-parse", "--show-prefix") or ""
    return RepoFacts(
        name=name or root.name or "project",
        branch=await git_branch(root),
        repo_id=repo_id_from_remote(remote) if remote else None,
        prefix=prefix,
    )
