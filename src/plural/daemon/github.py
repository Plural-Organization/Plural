"""GitHub as the person's own `gh` and git reach it: cloning a repository onto this computer to
open it as a project, opening a pull request for a task that is sent for review, and telling a
repository to send its events to the hub (ADR 0061).

Only GitHub, only `owner/name`: whatever the person typed is read down to those two names and the
URL is built here, so nothing they typed reaches git as an argument of its own. The list of their
repositories comes from the `gh` CLI when it is installed and signed in; without it a pasted name
still clones, as a public repository."""

import asyncio
import json
import os
import re
import shlex
import shutil
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Final
from urllib.parse import quote

from pydantic import BaseModel, TypeAdapter, ValidationError

from plural.daemon import pulls
from plural.daemon.operations import Problem
from plural.daemon.pulls import Failure, LineRemark, Pull, PullStanding

REPO: Final = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$")
_FORMS: Final = (
    re.compile(r"^https://(?:www\.)?github\.com/([^/]+/[^/]+?)(?:\.git)?/?$", re.IGNORECASE),
    re.compile(r"^git@github\.com:([^/]+/[^/]+?)(?:\.git)?$", re.IGNORECASE),
    re.compile(r"^([^/:@]+/[^/]+?)(?:\.git)?$"),
)
CLONE_TIMEOUT_S: Final = 10 * 60
LIST_TIMEOUT_S: Final = 30
LIST_LIMIT: Final = 100
# `<name>`, then `<name>-2` … when a folder of that name holds something else.
MAX_SUFFIX: Final = 50
# Only https, the URL built below: no file://, ext:: or other transports, submodules included.
SAFE_CONFIG: Final = ("protocol.allow=never", "protocol.https.allow=always")


class Repo(BaseModel):
    # The fields of `gh repo list --json`, as gh names them.
    nameWithOwner: str  # noqa: N815
    description: str | None = None
    isPrivate: bool = False  # noqa: N815
    updatedAt: str = ""  # noqa: N815


class _PullRequest(BaseModel):
    url: str


class _HookConfig(BaseModel):
    url: str = ""


class _Hook(BaseModel):
    id: int
    config: _HookConfig = _HookConfig()


_OPEN: Final = TypeAdapter(list[_PullRequest])
_LISTED: Final = TypeAdapter(list[Repo])
_HOOKS: Final = TypeAdapter(list[_Hook])
# argv, environment, seconds, and what goes in on standard input where something does.
Runner = Callable[..., Awaitable[tuple[int, str, str]]]


def parse_repo(text: str) -> str:
    """`owner/name` from `owner/name`, a github.com https URL or its ssh form; ValueError else."""
    text = text.strip()
    for form in _FORMS:
        found = form.match(text)
        if found:
            repo = found.group(1)
            if REPO.match(repo) and ".." not in repo and not repo.endswith("/."):
                return repo
            break
    raise ValueError("name a GitHub repository as owner/name or its github.com link")


async def _run(
    argv: list[str], env: dict[str, str], timeout: float, stdin: bytes | None = None
) -> tuple[int, str, str]:
    process = await asyncio.create_subprocess_exec(
        *argv,
        stdin=asyncio.subprocess.DEVNULL if stdin is None else asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=env,
    )
    try:
        out, err = await asyncio.wait_for(process.communicate(stdin), timeout)
    except TimeoutError:
        process.kill()
        await process.wait()
        raise
    return process.returncode or 0, out.decode(errors="replace"), err.decode(errors="replace")


class GitHub:
    def __init__(
        self,
        parent: Path | None = None,
        *,
        run: Runner = _run,
        which: Callable[[str], str | None] = shutil.which,
    ) -> None:
        # Where clones go: a folder of their own in the person's home.
        self.parent = parent or Path.home() / "Plural"
        self._run = run
        self._which = which
        self._cloning = asyncio.Lock()

    def _env(self) -> dict[str, str]:
        return {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GH_PROMPT_DISABLED": "1"}

    async def _gh(self, *args: str, stdin: bytes | None = None) -> tuple[int, str, str] | None:
        gh = self._which("gh")
        if gh is None:
            return None
        try:
            sent = {} if stdin is None else {"stdin": stdin}
            return await self._run([gh, *args], self._env(), LIST_TIMEOUT_S, **sent)
        except (TimeoutError, OSError):
            # A gh that hangs or will not start lists nothing; a pasted name still clones.
            return (1, "", "")

    async def repos(self) -> dict[str, object]:
        """The person's repositories and their organizations', newest first, as `gh` names them."""
        status = await self._gh("auth", "status", "--hostname", "github.com")
        if status is None or status[0] != 0:
            return {"gh": status is not None, "signed_in": False, "repos": []}
        fields = "nameWithOwner,description,isPrivate,updatedAt"
        _, orgs, _ = await self._gh("api", "user/orgs", "--jq", ".[].login") or (1, "", "")
        owners = [None, *(org for org in orgs.split() if REPO.match(f"{org}/x"))]
        listing = ("--json", fields, "--limit", str(LIST_LIMIT))
        found = await asyncio.gather(
            *(self._gh("repo", "list", *([owner] if owner else []), *listing) for owner in owners)
        )
        repos: dict[str, Repo] = {}
        for answer in found:
            if answer is None or answer[0] != 0:
                continue
            try:
                repos.update(
                    (repo.nameWithOwner, repo) for repo in _LISTED.validate_json(answer[1])
                )
            except ValidationError:
                continue
        newest = sorted(repos.values(), key=lambda repo: repo.updatedAt, reverse=True)
        return {"gh": True, "signed_in": True, "repos": [repo.model_dump() for repo in newest]}

    async def signed_in(self) -> bool:
        status = await self._gh("auth", "status", "--hostname", "github.com")
        return status is not None and status[0] == 0

    async def standing(self, pull: Pull) -> PullStanding | None:
        return await pulls.standing(self._gh, pull)

    async def failures(self, pull: Pull) -> list[Failure] | None:
        return await pulls.failures(self._gh, pull)

    async def remark(self, pull: Pull, head: str, remarks: tuple[LineRemark, ...]) -> str | None:
        return await pulls.remark(self._gh, pull, head, remarks)

    async def pull_request(
        self, repo: str, *, branch: str, base: str, title: str, text: str
    ) -> tuple[str | None, str]:
        """The open pull request of a branch that was pushed, opened now if there is none, and the
        page to open one by hand where `gh` cannot."""
        page = f"https://github.com/{repo}/compare/{quote(base)}...{quote(branch)}?expand=1"
        there = ("--repo", repo, "--head", branch, "--state", "open", "--json", "url")
        found = await self._gh("pr", "list", *there, "--base", base)
        if found is None or found[0] != 0:
            return None, page
        try:
            if already := _OPEN.validate_json(found[1]):
                return already[0].url, page
        except ValidationError:
            return None, page
        # Each value is joined to its option: a title that begins with a dash is still a title.
        asked = (f"--title={title}", f"--body={text}", f"--head={branch}", f"--base={base}")
        made = await self._gh("pr", "create", "--repo", repo, *asked)
        url = made[1].strip().splitlines()[-1:] if made is not None and made[0] == 0 else []
        return (url[0] if url and url[0].startswith("https://") else None), page

    async def _hooks_to(self, repo: str, to: str) -> list[int] | None:
        """The repository's webhooks whose address ends with `to`; None when `gh` cannot say, as
        for somebody who does not administer it."""
        found = await self._gh("api", f"repos/{repo}/hooks?per_page=100")
        if found is None or found[0] != 0:
            return None
        try:
            hooks = _HOOKS.validate_json(found[1])
        except ValidationError:
            return None
        return [hook.id for hook in hooks if hook.config.url.endswith(to)]

    async def connect_hook(
        self, repo: str, *, url: str, secret: str, events: Sequence[str]
    ) -> bool:
        """Has the repository send `events` to `url`, once however often it is asked. The secret
        goes in on standard input: arguments are read by every program on the computer."""
        there = await self._hooks_to(repo, url)
        if there is None:
            return False
        hook = {
            "active": True,
            "events": list(events),
            "config": {"url": url, "content_type": "json", "secret": secret, "insecure_ssl": "0"},
        }
        method, path = "POST", f"repos/{repo}/hooks"
        if there:
            method, path = "PATCH", f"{path}/{there[0]}"
        body = json.dumps(hook if there else {"name": "web", **hook}).encode()
        made = await self._gh("api", "--method", method, path, "--input", "-", stdin=body)
        return made is not None and made[0] == 0

    async def disconnect_hook(self, repo: str, to: str) -> bool:
        """Takes off the repository's webhooks whose address ends with `to`."""
        there = await self._hooks_to(repo, to)
        if there is None:
            return False
        gone = [
            await self._gh("api", "--method", "DELETE", f"repos/{repo}/hooks/{hook}")
            for hook in there
        ]
        return all(answer is not None and answer[0] == 0 for answer in gone)

    async def _origin(self, folder: Path) -> str | None:
        """The repository a folder is a clone of; `--file` reads the config and runs nothing."""
        git = self._which("git")
        config = folder / ".git" / "config"
        if git is None or not await asyncio.to_thread(config.is_file):
            return None
        argv = [git, "config", "--file", str(config), "--get", "remote.origin.url"]
        try:
            code, out, _ = await self._run(argv, self._env(), LIST_TIMEOUT_S)
        except (TimeoutError, OSError):
            return None
        try:
            return parse_repo(out).lower() if code == 0 else None
        except ValueError:
            return None

    async def clone(self, text: str) -> tuple[Path, bool]:
        """The folder holding a clone of the repository, and whether it was cloned just now."""
        try:
            repo = parse_repo(text)
        except ValueError as error:
            raise Problem(400, "bad_repo", str(error)) from error
        git = self._which("git")
        if git is None:
            raise Problem(409, "no_git", "install git to clone a repository")
        async with self._cloning:
            parent = self.parent.resolve()
            await asyncio.to_thread(parent.mkdir, parents=True, exist_ok=True)
            name = repo.split("/")[1]
            for n in range(1, MAX_SUFFIX + 1):
                dest = parent / (name if n == 1 else f"{name}-{n}")
                if dest.resolve().parent != parent:
                    raise Problem(400, "bad_repo", "that name leaves the projects folder")
                if not await asyncio.to_thread(dest.exists):
                    break
                if await self._origin(dest) == repo.lower():
                    return dest, False
            else:
                raise Problem(409, "no_room", f"too many folders named {name} in {parent}")
            argv = [git]
            for setting in SAFE_CONFIG:
                argv += ["-c", setting]
            gh = self._which("gh")
            if gh is not None:
                # A private repository signs in with gh's account, as `gh auth setup-git` would.
                helper = f"!{shlex.quote(gh)} auth git-credential"
                argv += [
                    "-c",
                    "credential.helper=",
                    "-c",
                    f"credential.https://github.com.helper={helper}",
                ]
            # Cloned beside it under a hidden name and moved in whole: a clone cut short (a timeout,
            # the daemon stopped) never leaves a folder that looks like a finished one.
            staging = parent / f".{dest.name}.cloning"
            await asyncio.to_thread(shutil.rmtree, staging, ignore_errors=True)
            argv += ["clone", "--", f"https://github.com/{repo}.git", str(staging)]
            try:
                code, _, err = await self._run(argv, self._env(), CLONE_TIMEOUT_S)
            except TimeoutError:
                code, err = 1, "the clone took too long"
            except OSError as error:
                code, err = 1, str(error)
            if code != 0:
                await asyncio.to_thread(shutil.rmtree, staging, ignore_errors=True)
                message = err.strip().splitlines()[-1:] or ["git clone failed"]
                raise Problem(502, "clone_failed", message[0][:500], repo=repo)
            await asyncio.to_thread(staging.rename, dest)
            return dest, True
