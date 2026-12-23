"""A session in a git worktree of its own (ADR 0044).

The daemon makes the worktree before it starts the host, on a branch cut from what the repository
has checked out, and keeps a note beside it saying where it came from. The session then works
there like in any folder; its work reaches the repository when the person merges it, and goes
away when they discard it. Nothing here deletes work that is not merged unless asked to.
"""

import asyncio
import json
import re
import secrets
import shutil
from contextlib import suppress
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Final
from weakref import WeakValueDictionary

from plural.security import git as safe_git
from plural.security.paths import real_path
from plural.security.private import owner_only
from plural.storage.running import running_rooms
from plural.storage.sessions import list_sessions

ROOT: Final = "worktrees"
BRANCH_PREFIX: Final = "plural/"
GIT_TIMEOUT_S: Final = 60.0
# Writing out a large repository. The app waits three minutes for the folder and its host.
CHECKOUT_TIMEOUT_S: Final = 110.0
_HEADS: Final = "refs/heads/"
NAMED: Final = 3
_COMMIT: Final = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
# One merge at a time in a repository: two sessions may be merged at once.
_merging: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()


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
    discarded: bool = False
    """Thrown away by the person. The note stays for the chats that are left: they are still
    listed with the project."""

    @property
    def workspace(self) -> Path:
        return Path(self.path) / self.inside

    @property
    def project(self) -> Path:
        """The folder the person opened, which the session opened a copy of."""
        return Path(self.repo) / self.inside

    @property
    def base_ref(self) -> str:
        """The base for git to look up: no tag or option can be meant by it."""
        return self.base if _COMMIT.fullmatch(self.base) else f"{_HEADS}{self.base}"


@dataclass(frozen=True, slots=True)
class Standing:
    """How far a worktree is from its base."""

    ahead: int
    """Commits the base does not have. With the base gone, those no other branch or tag has."""
    dirty: bool
    gone: bool = False
    unknown: bool = False
    """The base is gone, or git could not say: nothing here may be taken for merged."""

    @property
    def unmerged(self) -> bool:
        return self.ahead > 0 or self.dirty or self.unknown


async def git(folder: Path | str, *args: str) -> tuple[int, str, str]:
    """As `_whole`, with only the last line of what git complained of."""
    status, out, err = await _whole(folder, *args)
    return status, out, _last_line(err)


async def _whole(
    folder: Path | str, *args: str, timeout: float = GIT_TIMEOUT_S
) -> tuple[int, str, str]:
    """Without the repository's hooks: they are the person's programs, and run when the person
    commits, not when the daemon does."""
    try:
        return await safe_git.git(folder, *args, timeout=timeout)
    except TimeoutError:
        raise WorktreeError("git_timeout", f"git {args[0]} took too long") from None
    except OSError as error:
        raise WorktreeError("no_git", "git is not installed on this computer") from error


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


async def _checked_out(folder: Path | str) -> str:
    """The branch a folder is on, or nothing. Its full name is asked for: git shortens it to
    something else when a tag has the same name."""
    _, ref, _ = await git(folder, "symbolic-ref", "--quiet", "HEAD")
    return ref.removeprefix(_HEADS)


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


def project_of(state: Path, workspace: str | Path) -> Path:
    """The project a session belongs to: its folder, or the one its worktree was cut from."""
    worktree = of(state, workspace)
    return Path(workspace) if worktree is None else worktree.project


def sessions_in(state: Path, worktree: Worktree) -> dict[str, str]:
    """The saved and running sessions that work in a worktree, with their titles: a session that
    was forked, or edited at an earlier prompt, goes on in the same folder. Reads files."""
    found = [(entry.room, entry.workspace, "") for entry in running_rooms(state)]
    found += [(info.room, info.workspace, info.title) for info in list_sessions(state)]
    return {
        room: title
        for room, workspace, title in found
        if (used := of(state, workspace)) is not None and used.path == worktree.path
    }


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
    base = await _checked_out(repo)
    tag = secrets.token_hex(4)
    path = state / ROOT / f"{repo.name}-{tag}"
    # Git keeps branches as files: beside one named "plural" there is no room for "plural/…".
    taken = await _resolves(repo, f"{_HEADS}{BRANCH_PREFIX.rstrip('/')}")
    branch = f"{BRANCH_PREFIX.replace('/', '-') if taken else BRANCH_PREFIX}{tag}"
    await asyncio.to_thread(_private_dir, path.parent)
    made = Worktree(
        path=str(path),
        repo=str(repo),
        branch=branch,
        base=base or head,
        inside=await asyncio.to_thread(_inside, repo, folder),
    )
    add = ("worktree", "add", "--no-checkout", "-b", branch, str(path), head)
    write = ("checkout", "--force", "--quiet", "--no-recurse-submodules")
    try:
        await _must(repo, "worktree_failed", *add)
        # By itself: stopped at the limit, `worktree add` leaves the git it started writing on.
        status, _, err = await _whole(path, *write, timeout=CHECKOUT_TIMEOUT_S)
        if status != 0:
            raise WorktreeError("worktree_failed", _last_line(err) or "git checkout failed")
        if not await asyncio.to_thread(made.workspace.is_dir):
            raise WorktreeError(
                "folder_not_committed",
                f"nothing in {made.inside} is committed yet, so a worktree would not have it:"
                " commit it first",
            )
        await asyncio.to_thread(_write_note, _note(state, path), made)
    except BaseException:
        await undo(state, made)
        raise
    return made


async def undo(state: Path, worktree: Worktree) -> None:
    """Take back a worktree no session worked in yet, however far it was made."""
    await asyncio.to_thread(shutil.rmtree, worktree.path, ignore_errors=True)
    with suppress(WorktreeError):
        # Twice: git locks a worktree while it is being made.
        await _remove(worktree, "--force", "--force")
    await _forget(state, worktree)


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
        # Said only when so: a version from before it takes no note with a field it does not know.
        known = {key: value for key, value in asdict(worktree).items() if value is not False}
        json.dump(known, file, indent=2)


async def _resolves(folder: Path | str, ref: str) -> bool:
    status, _, _ = await git(folder, "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}")
    return status == 0


async def _commits(worktree: Worktree, *besides: str) -> int:
    """How many commits the session made that `besides` does not hold: those its folder is at,
    and those on its own branch, which the agent may have left for another one."""
    own = f"{_HEADS}{worktree.branch}"
    if await asyncio.to_thread(Path(worktree.path).is_dir):
        folder, tips = worktree.path, ["HEAD"]
    else:
        folder, left = worktree.repo, f"worktrees/{Path(worktree.path).name}/HEAD"
        tips = [left] if await _resolves(folder, left) else []
    if await _resolves(folder, own):
        tips.append(own)
    return int(await _must(folder, "git_failed", "rev-list", "--count", *tips, "--not", *besides))


def _elsewhere(worktree: Worktree) -> tuple[str, ...]:
    """Every ref but the session's own branch: a commit none of them holds goes with it."""
    return f"--exclude={worktree.branch}", "--branches", "--remotes", "--tags"


async def _dirty(worktree: Worktree) -> bool:
    """Whether the folder holds files git was not given, also where its config hides new ones."""
    if not await asyncio.to_thread(Path(worktree.path).is_dir):
        return False
    status = ("status", "--porcelain", "--untracked-files=all")
    return bool(await _must(worktree.path, "git_failed", *status))


async def standing(worktree: Worktree) -> Standing:
    gone = not await asyncio.to_thread(Path(worktree.path).is_dir)
    try:
        based = await _resolves(worktree.repo, worktree.base_ref)
        besides = (worktree.base_ref,) if based else _elsewhere(worktree)
        ahead, dirty = await _commits(worktree, *besides), await _dirty(worktree)
    except WorktreeError:
        # An app that does not know `unknown` is told there is something to lose.
        return Standing(ahead=0, dirty=True, gone=gone, unknown=True)
    return Standing(ahead=ahead, dirty=dirty, gone=gone, unknown=not based)


async def merge(worktree: Worktree, message: str) -> int:
    """Bring what the session's folder is at into the branch it was cut from: what is not
    committed yet is committed there first. Returns how many of its commits the base gained. A
    merge that does not go through leaves the repository as it was."""
    async with _merging.setdefault(worktree.repo, asyncio.Lock()):
        await _check_mergeable(worktree)
        if await _dirty(worktree):
            await _must(worktree.path, "commit_failed", "add", "-A")
            await _must(worktree.path, "commit_failed", "commit", "-m", message or "Session work")
        # The agent may have left its own branch for another one: what the person sees is merged.
        head = await _must(worktree.path, "git_failed", "rev-parse", "--verify", "HEAD")
        gained = ("rev-list", "--count", head, "--not", worktree.base_ref)
        ahead = int(await _must(worktree.repo, "git_failed", *gained))
        if ahead == 0:
            if await _commits(worktree, worktree.base_ref):
                raise WorktreeError(
                    "nothing_to_merge",
                    f"the session's folder is not on {worktree.branch}, which has commits that"
                    " are not merged: switch it back to that branch first",
                )
            raise WorktreeError("nothing_to_merge", "the session changed nothing yet")
        await _bring(worktree, head)
    return ahead


async def _check_mergeable(worktree: Worktree) -> None:
    """Refuses what cannot be merged as it is, before anything is committed."""
    repo, base = worktree.repo, worktree.base
    await _refuse_programs(repo)
    if not await asyncio.to_thread(Path(worktree.path).is_dir):
        raise WorktreeError("worktree_gone", "the session's folder is gone")
    if await _resolves(repo, "MERGE_HEAD"):
        raise WorktreeError(
            "merge_unfinished", "the repository is in the middle of a merge: finish it first"
        )
    if await _resolves(worktree.path, "MERGE_HEAD"):
        raise WorktreeError(
            "merge_unfinished", "the session is in the middle of a merge of its own"
        )
    if not await _resolves(repo, worktree.base_ref):
        raise WorktreeError(
            "base_gone",
            f"{base} is no longer in the repository: merge {worktree.branch} in a terminal",
        )
    current = await _checked_out(repo)
    if current != base:
        raise WorktreeError(
            "other_branch",
            f"the repository is on {current or 'no branch'}: switch it to {base} first",
        )
    new = await _must(
        worktree.path, "git_failed", "ls-files", "--others", "--exclude-standard", "-z"
    )
    # Git lists a folder only when it is a repository itself: of that, it would commit a number.
    if nested := [name.rstrip("/") for name in new.split("\0") if name.endswith("/")]:
        raise WorktreeError(
            "nested_repository",
            f"a repository was made inside the worktree, and its files would not be merged:"
            f" {_named(nested)}. Move it out, or remove its .git",
        )


async def _bring(worktree: Worktree, head: str) -> None:
    """Merge one commit into what the repository has checked out, or leave it as it was."""
    repo = worktree.repo
    branch = await _checked_out(worktree.path) or worktree.branch
    # Said in full: the repository's config may ask for a merge that is not committed.
    how = ("--commit", "--no-squash", "--no-edit", "-m", f"Merge branch '{branch}'")
    failed: BaseException | None = None
    err = ""
    try:
        status, _, err = await _whole(repo, "merge", *how, head)
        if status == 0:
            return
    except (WorktreeError, asyncio.CancelledError) as error:
        failed = error
    # Only a merge begun here is taken back: another one is the person's own.
    _, begun, _ = await git(repo, "rev-parse", "--verify", "--quiet", "MERGE_HEAD")
    if begun == head:
        _, conflicts, _ = await git(repo, "diff", "--name-only", "--diff-filter=U", "-z")
        await git(repo, "merge", "--abort")
        if conflicts:
            err = f"it conflicts with {worktree.base} in {_named(conflicts.split('\0'))}"
    elif in_the_way := [line.strip() for line in err.splitlines() if line.startswith("\t")]:
        # Git names the files between its own words, which may be in any language.
        err = f"files in the repository that are not committed are in the way: {_named(in_the_way)}"
    raise failed or WorktreeError(
        "merge_refused",
        _last_line(err) or f"{branch} does not merge into {worktree.base} as it is",
    )


def _named(files: list[str]) -> str:
    files = [name for name in files if name]
    more = len(files) - NAMED
    return ", ".join(files[:NAMED]) + (f" and {more} more" if more > 0 else "")


async def _remove(worktree: Worktree, *force: str) -> None:
    """The folder and then the branch: when git refuses the first, both stay."""
    status, _, err = await git(worktree.repo, "worktree", "remove", *force, worktree.path)
    if status != 0 and await asyncio.to_thread(Path(worktree.path).is_dir):
        raise WorktreeError("discard_failed", err or "git worktree remove failed")
    await git(worktree.repo, "branch", "-D", worktree.branch)


async def _forget(state: Path, worktree: Worktree) -> None:
    await asyncio.to_thread(_note(state, Path(worktree.path)).unlink, missing_ok=True)


async def discard(state: Path, worktree: Worktree) -> None:
    """Throw the session's work away: the worktree and its branch. The note says so from then on,
    until the last session that worked there is deleted."""
    await _remove(worktree, "--force")
    note = _note(state, Path(worktree.path))
    await asyncio.to_thread(_write_note, note, replace(worktree, discarded=True))


async def retire(state: Path, worktree: Worktree) -> bool:
    """Clear away the worktree of a session that was deleted, when no other session works in it
    and nothing would be lost: every commit is held by another branch, a remote one or a tag, and
    no file waits for one. Otherwise, and when git cannot say or refuses, it stays, with its
    branch. Says which."""
    if await asyncio.to_thread(sessions_in, state, worktree):
        return False
    try:
        if not worktree.discarded:
            if await _commits(worktree, *_elsewhere(worktree)) or await _dirty(worktree):
                return False
            await _remove(worktree)
    except WorktreeError:
        return False
    await _forget(state, worktree)
    return True
