"""A session in a git worktree of its own (ADR 0044).

The daemon makes the worktree before it starts the host, on a branch cut from what the repository
has checked out, and keeps a note beside it saying where it came from. The session then works
there like in any folder; its work reaches the repository when the person merges it, and goes
away when they discard it. Nothing here deletes work that is not merged unless asked to.
"""

import asyncio
import json
import secrets
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Final

from plural.security import git as safe_git
from plural.security.paths import real_path
from plural.security.private import owner_only

ROOT: Final = "worktrees"
BRANCH_PREFIX: Final = "plural/"
GIT_TIMEOUT_S: Final = 60.0


class WorktreeError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class Worktree:
    path: str
    """The worktree's own folder."""
    repo: str
    """The repository it was cut from."""
    branch: str
    base: str
    """The branch the repository had checked out, or a commit when it had none."""
    inside: str = ""
    """The folder the session opened, under the repository's root; empty for the root itself."""

    @property
    def workspace(self) -> Path:
        return Path(self.path) / self.inside


@dataclass(frozen=True, slots=True)
class Standing:
    """How far a worktree is from its base."""

    ahead: int
    dirty: bool
    gone: bool = False

    @property
    def unmerged(self) -> bool:
        return self.ahead > 0 or self.dirty


async def git(folder: Path | str, *args: str) -> tuple[int, str, str]:
    """Without the repository's hooks: they are the person's programs, and run when the person
    commits, not when the daemon does."""
    try:
        status, out, err = await safe_git.git(folder, *args, timeout=GIT_TIMEOUT_S)
    except TimeoutError:
        raise WorktreeError("git_timeout", f"git {args[0]} took too long") from None
    except OSError as error:
        raise WorktreeError("no_git", "git is not installed on this computer") from error
    return status, out, _last_line(err)


async def _refuse_programs(repo: Path | str) -> None:
    """Files are written and merged here through the filters and drivers the repository's config
    names, and a project may have come from somebody else with that config."""
    found = await safe_git.programs(repo, timeout=GIT_TIMEOUT_S)
    if found:
        raise WorktreeError(
            "runs_programs",
            f"this repository's config runs programs ({', '.join(found)}); use it in a terminal",
        )


def _last_line(err: str) -> str:
    lines = [line for line in err.splitlines() if line.strip()]
    return lines[-1].strip() if lines else ""


async def _must(folder: Path | str, code: str, *args: str) -> str:
    status, out, err = await git(folder, *args)
    if status != 0:
        raise WorktreeError(code, err or f"git {args[0]} failed")
    return out


def _note(state: Path, path: Path) -> Path:
    return state / ROOT / f"{path.name}.json"


def of(state: Path, workspace: str | Path | None) -> Worktree | None:
    """The worktree a session's folder belongs to, if the daemon made one for it. Reads a file."""
    if workspace is None:
        return None
    root = state / ROOT
    try:
        # A session keeps the real name of its folder; the state's may go through a link.
        top = real_path(Path(workspace)).relative_to(real_path(root)).parts[0]
        raw = json.loads((root / f"{top}.json").read_text(encoding="utf-8"))
        return Worktree(**raw)
    except (ValueError, IndexError, OSError, TypeError):
        return None


async def create(state: Path, folder: Path) -> Worktree:
    """A worktree for a new session that opens `folder`, on a branch cut from what is checked
    out there now."""
    status, top, _ = await git(folder, "rev-parse", "--show-toplevel")
    if status != 0:
        raise WorktreeError("not_a_repository", "a worktree needs a git repository")
    repo = Path(top)
    status, head, _ = await git(repo, "rev-parse", "--verify", "--quiet", "HEAD")
    if status != 0:
        raise WorktreeError("no_commits", "the repository has no commit to branch from yet")
    await _refuse_programs(repo)
    _, base, _ = await git(repo, "symbolic-ref", "--quiet", "--short", "HEAD")
    tag = secrets.token_hex(4)
    path = state / ROOT / f"{repo.name}-{tag}"
    branch = f"{BRANCH_PREFIX}{tag}"
    await asyncio.to_thread(_private_dir, path.parent)
    await _must(repo, "worktree_failed", "worktree", "add", "-b", branch, str(path), head)
    made = Worktree(
        path=str(path),
        repo=str(repo),
        branch=branch,
        base=base or head,
        inside=await asyncio.to_thread(_inside, repo, folder),
    )
    await asyncio.to_thread(_write_note, _note(state, path), made)
    return made


def _inside(repo: Path, folder: Path) -> str:
    try:
        inside = real_path(folder).relative_to(real_path(repo)).as_posix()
    except ValueError:
        return ""
    return "" if inside == "." else inside


def _private_dir(path: Path) -> None:
    path.mkdir(mode=0o700, parents=True, exist_ok=True)


def _write_note(path: Path, worktree: Worktree) -> None:
    with path.open("w", encoding="utf-8") as file:
        owner_only(file.fileno())
        json.dump(asdict(worktree), file, indent=2)


async def standing(worktree: Worktree) -> Standing:
    if not await asyncio.to_thread(Path(worktree.path).is_dir):
        return Standing(ahead=0, dirty=False, gone=True)
    (_, count, _), (_, changed, _) = await asyncio.gather(
        git(worktree.path, "rev-list", "--count", f"{worktree.base}..HEAD"),
        git(worktree.path, "status", "--porcelain"),
    )
    return Standing(ahead=int(count) if count.isdigit() else 0, dirty=bool(changed))


async def merge(worktree: Worktree, message: str) -> int:
    """Bring the session's work into the branch it was cut from: what is not committed yet is
    committed on the session's branch first. Returns how many commits went in. A merge that
    does not go through leaves the repository as it was."""
    await _refuse_programs(worktree.repo)
    if await git(worktree.path, "status", "--porcelain") != (0, "", ""):
        await _must(worktree.path, "commit_failed", "add", "-A")
        await _must(worktree.path, "commit_failed", "commit", "-m", message or "Session work")
    ahead = (await standing(worktree)).ahead
    if ahead == 0:
        raise WorktreeError("nothing_to_merge", "the session changed nothing yet")
    _, current, _ = await git(worktree.repo, "symbolic-ref", "--quiet", "--short", "HEAD")
    if current != worktree.base:
        raise WorktreeError(
            "other_branch",
            f"the repository is on {current or 'no branch'}: switch it to {worktree.base} first",
        )
    status, _, err = await git(worktree.repo, "merge", "--no-edit", worktree.branch)
    if status != 0:
        # Nothing is left half merged: the person's folder is as it was.
        await git(worktree.repo, "merge", "--abort")
        raise WorktreeError(
            "merge_refused",
            err or f"{worktree.branch} does not merge into {worktree.base} as it is",
        )
    return ahead


async def discard(state: Path, worktree: Worktree) -> None:
    """Throw the session's work away: the worktree, its branch and the note."""
    if await asyncio.to_thread(Path(worktree.path).is_dir):
        await _must(worktree.repo, "discard_failed", "worktree", "remove", "--force", worktree.path)
    else:
        await git(worktree.repo, "worktree", "prune")
    await git(worktree.repo, "branch", "-D", worktree.branch)
    await asyncio.to_thread(_note(state, Path(worktree.path)).unlink, missing_ok=True)


async def retire(state: Path, worktree: Worktree) -> bool:
    """Clear away the worktree of a session that is being deleted, when nothing would be lost:
    its work is merged, or it made none. Otherwise it stays, with its branch. Says which."""
    if (await standing(worktree)).unmerged:
        return False
    await discard(state, worktree)
    return True
