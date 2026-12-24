"""A session in a git worktree of its own (ADR 0044).

The daemon makes the worktree before it starts the host, on a branch cut from what the repository
has checked out, and keeps a note beside it saying where it came from. The session then works
there like in any folder; its work reaches the repository when the person merges it, and goes
away when they discard it. Nothing here deletes work that is not merged unless asked to.

A task of a team (ADR 0058) is cut from the remote's branch instead, as it is there now, and its
work goes to the others for review and not into the person's folder.
"""

import asyncio
import hashlib
import json
import re
import secrets
import shutil
from contextlib import suppress
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Final
from weakref import WeakValueDictionary

from plural.host.repo import repo_id_from_remote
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
FETCH_TIMEOUT_S: Final = 90.0
_HEADS: Final = "refs/heads/"
_REMOTES: Final = "refs/remotes/"
NAMED: Final = 3
_COMMIT: Final = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
# What a task's title gives its branch: enough to tell it by.
BRANCH_WORDS: Final = 5
BRANCH_WORDS_CHARS: Final = 40
MAX_SUFFIX: Final = 50
# A sign-in written into a remote's address, which git repeats when it complains.
_IN_ADDRESS: Final = re.compile(r"(?<=://)[^/@\s]+@")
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
    remote: str = ""
    """The remote whose branch `base` is, for a team's task; empty for a branch of the folder."""
    task: str = ""
    """The task of a team it was made for."""
    sent_as: str = ""
    """What its branch is called on the remote, when that is another name: a task that comes back
    to a clone finds the branch of the first time still there."""

    @property
    def workspace(self) -> Path:
        return Path(self.path) / self.inside

    @property
    def project(self) -> Path:
        """The folder the person opened, which the session opened a copy of."""
        return Path(self.repo) / self.inside

    @property
    def remote_branch(self) -> str:
        return self.sent_as or self.branch

    @property
    def base_ref(self) -> str:
        """The base for git to look up: no tag or option can be meant by it."""
        if self.remote:
            return f"{_REMOTES}{self.remote}/{self.base}"
        return self.base if _COMMIT.fullmatch(self.base) else f"{_HEADS}{self.base}"


@dataclass(frozen=True, slots=True)
class Start:
    """Where the work on a task begins: read from the remote, with nothing made yet."""

    repo: Path
    remote: str
    base: str
    branch: str
    head: str
    continued: bool = False
    """The branch was on the remote already, from whoever had the task before."""
    sent_as: str = ""
    """Its name there, when the clone has another branch of that name."""


@dataclass(frozen=True, slots=True)
class Outgoing:
    """What sending a task's work for review would show the others."""

    commits: tuple[str, ...]
    """The subjects of the commits the base does not have, oldest first."""
    uncommitted: tuple[str, ...]
    """Files that would be committed first."""

    @property
    def files(self) -> str:
        """Names the list of files, for a sending to say which one the person saw."""
        return hashlib.sha256("\0".join(self.uncommitted).encode()).hexdigest()


@dataclass(frozen=True, slots=True)
class Standing:
    """How far a worktree is from its base."""

    ahead: int
    """Commits the base does not have. With the base gone, those no other branch or tag has."""
    dirty: bool
    gone: bool = False
    unknown: bool = False
    """The base is gone, or git could not say: nothing here may be taken for merged."""
    sent: bool = False
    """A task's branch is on the remote with all of it, as far as was last seen there."""

    @property
    def unmerged(self) -> bool:
        return self.ahead > 0 or self.dirty or self.unknown


async def git(folder: Path | str, *args: str) -> tuple[int, str, str]:
    """As `_whole`, with only the last line of what git complained of."""
    status, out, err = await _whole(folder, *args)
    return status, out, _last_line(err)


async def _whole(
    folder: Path | str, *args: str, timeout: float = GIT_TIMEOUT_S, remote: bool = False
) -> tuple[int, str, str]:
    """Without the repository's hooks: they are the person's programs, and run when the person
    commits, not when the daemon does."""
    try:
        return await safe_git.git(folder, *args, timeout=timeout, remote=remote)
    except TimeoutError:
        raise WorktreeError("git_timeout", f"git {args[0]} took too long") from None
    except OSError as error:
        raise WorktreeError("no_git", "git is not installed on this computer") from error


async def _refuse_programs(repo: Path | str, *, remote: bool = False) -> None:
    """Files are written and merged here through the filters and drivers the repository's config
    names, and a project may have come from somebody else with that config."""
    found = await safe_git.programs(repo, timeout=GIT_TIMEOUT_S, remote=remote)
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
    made = Worktree(
        path=str(path),
        repo=str(repo),
        branch=f"{await _prefix(repo)}{tag}",
        base=base or head,
        inside=await asyncio.to_thread(_inside, repo, folder),
    )
    return await _add(state, made, head)


async def _prefix(repo: Path) -> str:
    # Git keeps branches as files: beside one named "plural" there is no room for "plural/…".
    taken = await _resolves(repo, f"{_HEADS}{BRANCH_PREFIX.rstrip('/')}")
    return BRANCH_PREFIX.replace("/", "-") if taken else BRANCH_PREFIX


async def _add(state: Path, made: Worktree, head: str) -> Worktree:
    """Has git make the worktree with its branch at `head`, or leaves nothing of it behind."""
    repo, path = Path(made.repo), Path(made.path)
    await asyncio.to_thread(_private_dir, path.parent)
    add = ("worktree", "add", "--no-checkout", "-b", made.branch, str(path), head)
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


async def start_of_task(
    folder: Path, repo_id: str, base: str | None, *, number: int, title: str, pushed: str | None
) -> Start:
    """Where a task's work begins in the person's clone: at the base as the remote has it now, or
    at the branch somebody `pushed` for it before. Fetches, and changes nothing the person sees."""
    status, top, _ = await git(folder, "rev-parse", "--show-toplevel")
    if status != 0:
        raise WorktreeError("not_a_repository", "a worktree needs a git repository")
    repo = Path(top)
    await _refuse_programs(repo, remote=True)
    remote = await _remote_named(repo, repo_id)
    prefix = await _prefix(repo)
    wanted = f"{prefix}t{number}"
    asked = ("HEAD", f"{_HEADS}{wanted}*", *((f"{_HEADS}{pushed}",) if pushed else ()))
    listed = await _reach(repo, "ls-remote", "--symref", "--", remote, *asked)
    main, there = _listed(listed)
    base = base or main
    if base is None:
        raise WorktreeError("no_base", f"{repo_id} does not say which branch is its main one")
    continued = pushed is not None and pushed in there
    names = [base, pushed] if continued and pushed is not None else [base]
    await _fetch(repo, remote, *names)
    tip = f"{_REMOTES}{remote}/{names[-1]}^{{commit}}"
    head = await _must(repo, "git_failed", "rev-parse", "--verify", tip)
    branch = pushed if continued and pushed is not None else f"{wanted}{_words(title)}"
    # The branch that is gone on with keeps its name there, and here too unless the clone has one;
    # any other never takes one that is used.
    name = await _free_name(repo, branch, there - {pushed} if continued else there)
    return Start(
        repo=repo,
        remote=remote,
        base=base,
        branch=name,
        head=head,
        continued=continued,
        sent_as=branch if continued and branch != name else "",
    )


async def pushed_change(
    folder: Path, repo_id: str, base: str | None, branch: str
) -> tuple[Path, str, str]:
    """The clone, and the commits a task's base and its pushed branch are at on the remote now, for
    somebody who only reads the change. They are fetched as the remote's own branches: nothing is
    checked out, no hook runs, and no branch or file of the person changes."""
    status, top, _ = await git(folder, "rev-parse", "--show-toplevel")
    if status != 0:
        raise WorktreeError("not_a_repository", "choose your clone of the task's repository")
    repo = Path(top)
    await _refuse_programs(repo, remote=True)
    remote = await _remote_named(repo, repo_id)
    asked = ("HEAD", f"{_HEADS}{branch}")
    listed = await _reach(repo, "ls-remote", "--symref", "--", remote, *asked)
    main, there = _listed(listed)
    base = base or main
    if base is None:
        raise WorktreeError("no_base", f"{repo_id} does not say which branch is its main one")
    if branch not in there:
        raise WorktreeError("branch_gone", f"{branch} is not on {repo_id} any more")
    await _fetch(repo, remote, base, branch)
    tips = [
        await _must(
            repo, "git_failed", "rev-parse", "--verify", f"{_REMOTES}{remote}/{name}^{{commit}}"
        )
        for name in (base, branch)
    ]
    return repo, tips[0], tips[1]


def _listed(listed: str) -> tuple[str | None, set[str]]:
    """What `ls-remote --symref` said: the main branch, and the branches that are there."""
    main: str | None = None
    there = set[str]()
    for line in listed.splitlines():
        value, _, ref = line.partition("\t")
        if ref == "HEAD" and value.startswith("ref: "):
            main = value.removeprefix("ref: ").removeprefix(_HEADS)
        elif ref.startswith(_HEADS):
            there.add(ref.removeprefix(_HEADS))
    return main, there


async def create_for_task(state: Path, start: Start, task: str) -> Worktree:
    """The worktree a task is worked on in, at the root of its repository."""
    made = Worktree(
        path=str(state / ROOT / f"{start.repo.name}-{secrets.token_hex(4)}"),
        repo=str(start.repo),
        branch=start.branch,
        base=start.base,
        remote=start.remote,
        task=task,
        sent_as=start.sent_as,
    )
    if await _resolves(start.repo, f"{_HEADS}{start.branch}"):
        # Taken since it was chosen: what is undone below would be somebody's branch.
        raise WorktreeError("branch_exists", f"there is a branch {start.branch} already")
    return await _add(state, made, start.head)


async def _remote_named(repo: Path, repo_id: str) -> str:
    """The remote that is `repo_id`: `origin` first, but a person who works from a fork has the
    team's repository under another name."""
    names = (await _must(repo, "git_failed", "remote")).splitlines()
    for name in sorted(names, key=lambda name: name != "origin"):
        _, url, _ = await git(repo, "config", "--get", f"remote.{name}.url")
        if repo_id_from_remote(url) == repo_id:
            return name
    raise WorktreeError("other_repository", f"none of this folder's remotes is {repo_id}")


async def _fetch(repo: Path, remote: str, *branches: str) -> None:
    refs = [f"+{_HEADS}{name}:{_REMOTES}{remote}/{name}" for name in branches]
    quietly = ("--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head")
    await _reach(repo, "fetch", *quietly, "--no-auto-maintenance", "--", remote, *refs)


async def _reach(repo: Path, *args: str) -> str:
    status, out, err = await _whole(repo, *args, timeout=FETCH_TIMEOUT_S, remote=True)
    if status != 0:
        said = _IN_ADDRESS.sub("", _last_line(err))
        raise WorktreeError("remote_failed", said or f"git {args[0]} failed")
    return out


def _words(title: str) -> str:
    """A title as the end of a branch's name; nothing for one with no letters git tools agree on."""
    words = re.findall(r"[a-z0-9]+", title.lower())[:BRANCH_WORDS]
    said = "-".join(words)[:BRANCH_WORDS_CHARS].rstrip("-")
    return f"-{said}" if said else ""


async def _free_name(repo: Path, branch: str, there: set[str]) -> str:
    for n in range(1, MAX_SUFFIX + 1):
        name = branch if n == 1 else f"{branch}-{n}"
        if name not in there and not await _resolves(repo, f"{_HEADS}{name}"):
            return name
    raise WorktreeError("no_branch_name", f"there are too many branches named {branch}")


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
        known = {key: value for key, value in asdict(worktree).items() if value or key == "inside"}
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
    sent = not dirty and not gone and await _sent(worktree)
    return Standing(ahead=ahead, dirty=dirty, gone=gone, unknown=not based, sent=sent)


def _pushed(worktree: Worktree) -> str:
    """The task's branch as the remote had it when git last pushed or fetched."""
    return f"refs/remotes/{worktree.remote}/{worktree.remote_branch}"


async def _sent(worktree: Worktree) -> bool:
    if not worktree.task or not await _resolves(worktree.repo, _pushed(worktree)):
        return False
    return await _commits(worktree, _pushed(worktree)) == 0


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
        branch = await _checked_out(worktree.path) or worktree.branch
        await _bring(worktree.repo, head, f"Merge branch '{branch}'", named=worktree.base)
    return ahead


async def _check_mergeable(worktree: Worktree) -> None:
    """Refuses what cannot be merged as it is, before anything is committed."""
    repo, base = worktree.repo, worktree.base
    if worktree.task:
        raise WorktreeError(
            "team_task", "this is a task of the team: its work goes to them for review"
        )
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
    await _refuse_nested(worktree)


async def _refuse_nested(worktree: Worktree) -> None:
    new = await _must(
        worktree.path, "git_failed", "ls-files", "--others", "--exclude-standard", "-z"
    )
    # Git lists a folder only when it is a repository itself: of that, it would commit a number.
    if nested := [name.rstrip("/") for name in new.split("\0") if name.endswith("/")]:
        raise WorktreeError(
            "nested_repository",
            f"a repository was made inside the worktree, and its files would be left out:"
            f" {_named(nested)}. Move it out, or remove its .git",
        )


async def _bring(
    repo: Path | str, head: str, message: str, *, named: str, conflict: str = "merge_refused"
) -> None:
    """Merge one commit into what a folder has checked out, or leave the folder as it was. `named`
    is the base of the two, for the person to read."""
    # Said in full: the repository's config may ask for a merge that is not committed.
    how = ("--commit", "--no-squash", "--no-edit", "-m", message)
    failed: BaseException | None = None
    code, err = "merge_refused", ""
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
            code = conflict
            err = f"it conflicts with {named} in {_named(conflicts.split('\0'))}"
    elif in_the_way := [line.strip() for line in err.splitlines() if line.startswith("\t")]:
        # Git names the files between its own words, which may be in any language.
        err = f"files in the repository that are not committed are in the way: {_named(in_the_way)}"
    raise failed or WorktreeError(
        code, _last_line(err) or f"it does not merge with {named} as it is"
    )


def _checked_task(worktree: Worktree) -> Worktree:
    if not worktree.task:
        raise WorktreeError("no_task", "this session was not started for a task of the team")
    if not Path(worktree.path).is_dir():
        raise WorktreeError("worktree_gone", "the session's folder is gone")
    return worktree


async def outgoing(worktree: Worktree, *, again: bool = False) -> Outgoing:
    """Looks only, and reaches no remote: the base is as it was last fetched. When it goes `again`
    to a pull request, the commits that are there already are left out."""
    await asyncio.to_thread(_checked_task, worktree)
    besides = [worktree.base_ref]
    if again and await _resolves(worktree.repo, _pushed(worktree)):
        besides.append(_pushed(worktree))
    said = ("log", "--reverse", "--no-merges", "--format=%s", "HEAD", "--not", *besides)
    commits = await _must(worktree.path, "git_failed", *said)
    changed = ("diff", "--name-only", "-z", "HEAD")
    new = ("ls-files", "--others", "--exclude-standard", "-z")
    files = [await _must(worktree.path, "git_failed", *ask) for ask in (changed, new)]
    return Outgoing(
        commits=tuple(line for line in commits.splitlines() if line),
        uncommitted=tuple(sorted({name for part in files for name in part.split("\0") if name})),
    )


async def head(worktree: Worktree) -> tuple[str, bool]:
    """The commit a task's worktree is at, and whether something in it is not committed."""
    await asyncio.to_thread(_checked_task, worktree)
    at = await _must(worktree.path, "git_failed", "rev-parse", "--verify", "HEAD")
    return at, await _dirty(worktree)


async def send(worktree: Worktree, repo_id: str, *, message: str, files: str) -> None:
    """Brings a task's branch up to its base as the remote has it now, and pushes it there with
    the person's own sign-in, never by force. What is not committed is committed first, when it is
    the `files` the person saw. On a conflict nothing is pushed, and the branch is as it was."""
    await asyncio.to_thread(_checked_task, worktree)
    path = worktree.path
    async with _merging.setdefault(worktree.repo, asyncio.Lock()):
        await _commit_seen(worktree, repo_id, message=message, files=files)
        await _fetch(Path(worktree.repo), worktree.remote, worktree.base)
        base = await _must(path, "git_failed", "rev-parse", "--verify", worktree.base_ref)
        if await _must(path, "git_failed", "rev-list", "--count", "HEAD", "--not", base) == "0":
            raise WorktreeError("nothing_to_review", "the session changed nothing yet")
        named = worktree.base
        message = f"Merge branch '{named}' into {worktree.remote_branch}"
        await _bring(path, base, message, named=named, conflict="conflicts")
        await _push(worktree)


async def hand_over(
    worktree: Worktree, repo_id: str, *, message: str, files: str
) -> tuple[bool, int]:
    """Pushes a task's work as it is, for a colleague to go on with: the base is not merged in, so
    half-done work does not have to agree with it first. Otherwise as `send`. Answers whether there
    was anything to push, and how many files the work changes."""
    await asyncio.to_thread(_checked_task, worktree)
    path = worktree.path
    async with _merging.setdefault(worktree.repo, asyncio.Lock()):
        await _commit_seen(worktree, repo_id, message=message, files=files)
        base = worktree.base_ref
        if await _must(path, "git_failed", "rev-list", "--count", "HEAD", "--not", base) == "0":
            return False, 0
        changed = await _must(path, "git_failed", "diff", "--name-only", "-z", f"{base}...HEAD")
        await _push(worktree)
    return True, len([name for name in changed.split("\0") if name])


async def _commit_seen(worktree: Worktree, repo_id: str, *, message: str, files: str) -> None:
    """Refuses a worktree whose work must not leave it, and commits what is not committed when it
    is the `files` the person saw."""
    path, branch = worktree.path, worktree.branch
    await _refuse_programs(path, remote=True)
    await _check_remote(worktree, repo_id)
    if await _resolves(path, "MERGE_HEAD"):
        raise WorktreeError(
            "merge_unfinished", "the session is in the middle of a merge of its own"
        )
    if (current := await _checked_out(path)) != branch:
        raise WorktreeError(
            "other_branch",
            f"the session is on {current or 'no branch'}: switch it back to {branch} first",
        )
    if await _dirty(worktree):
        if (await outgoing(worktree)).files != files:
            raise WorktreeError(
                "files_changed", "the files have changed since you looked: look again first"
            )
        await _refuse_nested(worktree)
        await _must(path, "commit_failed", "add", "-A")
        await _must(path, "commit_failed", "commit", "-m", message)


async def _push(worktree: Worktree) -> None:
    # Whatever the config adds to a push is left out: this branch goes, and nothing with it.
    plain = ("--no-follow-tags", "--no-signed", "--recurse-submodules=no", "--quiet")
    ref = f"{_HEADS}{worktree.branch}:{_HEADS}{worktree.remote_branch}"
    await _reach(Path(worktree.path), "push", *plain, "--", worktree.remote, ref)


async def _check_remote(worktree: Worktree, repo_id: str) -> None:
    """The remote may have been pointed elsewhere since the task was taken, or push to a place it
    does not fetch from: the work goes to the task's repository and nowhere else."""
    for key in ("url", "pushurl"):
        name = f"remote.{worktree.remote}.{key}"
        _, urls, _ = await git(worktree.repo, "config", "--get-all", name)
        found = urls.splitlines()
        if any(repo_id_from_remote(url) != repo_id for url in found) or (
            key == "url" and not found
        ):
            raise WorktreeError(
                "other_repository", f"{worktree.remote} is not only {repo_id} any more"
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
