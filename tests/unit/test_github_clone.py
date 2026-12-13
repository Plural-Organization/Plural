import asyncio
import json
import os
import shutil
from collections.abc import Callable
from pathlib import Path

import pytest

from plural.daemon import github as github_module
from plural.daemon.github import GitHub, parse_repo
from plural.daemon.operations import Problem


@pytest.mark.parametrize(
    ("text", "repo"),
    [
        ("octo/app", "octo/app"),
        ("  octo/app.js  ", "octo/app.js"),
        ("https://github.com/octo/app", "octo/app"),
        ("https://github.com/octo/app.git", "octo/app"),
        ("https://github.com/octo/app/", "octo/app"),
        ("git@github.com:octo/app.git", "octo/app"),
        ("octo/.github", "octo/.github"),
    ],
)
def test_a_repository_is_read_down_to_owner_and_name(text: str, repo: str) -> None:
    assert parse_repo(text) == repo


@pytest.mark.parametrize(
    "text",
    [
        "",
        "app",
        "octo/../etc",
        "octo/..",
        "octo/.",
        "../octo/app",
        "octo/app/extra",
        "-octo/app",
        "octo/app --upload-pack=touch",
        "--upload-pack=x/y",
        "https://gitlab.com/octo/app",
        "https://github.com.evil.example/octo/app",
        "http://github.com/octo/app",
        "ssh://git@github.com/octo/app",
        "git@evil.example:octo/app.git",
        "file:///tmp/octo/app",
        "ext::sh -c touch% /tmp/x",
        "octo/app;rm",
        "o" * 40 + "/app",
    ],
)
def test_anything_but_a_github_repository_is_refused(text: str) -> None:
    with pytest.raises(ValueError, match="owner/name"):
        parse_repo(text)


class Runner:
    """git and gh as a stub: a clone makes the folder it names, with that remote."""

    def __init__(self, code: int = 0) -> None:
        self.code = code
        self.ran: list[tuple[list[str], dict[str, str]]] = []

    async def __call__(
        self, argv: list[str], env: dict[str, str], timeout: float
    ) -> tuple[int, str, str]:
        self.ran.append((argv, env))
        if "config" in argv:
            # Reading a remote is git's own work: done by the real one.
            return await github_module._run(argv, env, timeout)  # pyright: ignore[reportPrivateUsage]
        if "clone" in argv:
            dest = Path(argv[-1])
            await asyncio.to_thread(dest.mkdir)
            if self.code != 0:
                return self.code, "", "fatal: repository not found\n"
            await asyncio.to_thread(_origin, dest, argv[-2])
        return self.code, "", ""

    def clones(self) -> list[list[str]]:
        return [argv for argv, _ in self.ran if "clone" in argv]


def _origin(folder: Path, url: str) -> None:
    (folder / ".git").mkdir(parents=True)
    (folder / ".git" / "config").write_text(f'[remote "origin"]\n\turl = {url}\n')


def _which(gh: bool) -> Callable[[str], str | None]:
    return lambda name: shutil.which("git") if name == "git" else ("/opt/gh" if gh else None)


async def test_a_clone_builds_its_own_url_and_runs_git_without_prompts(tmp_path: Path) -> None:
    runner = Runner()
    github = GitHub(tmp_path / "Plural", run=runner, which=_which(gh=False))
    path, cloned = await github.clone("https://github.com/octo/app.git")
    assert (path, cloned) == (tmp_path / "Plural" / "app", True)
    ((argv, env),) = [(a, e) for a, e in runner.ran if "clone" in a]
    assert argv[1:] == [
        "-c", "protocol.allow=never", "-c", "protocol.https.allow=always",
        "clone", "--", "https://github.com/octo/app.git", str(path.parent / ".app.cloning"),
    ]  # fmt: skip
    assert (path / ".git" / "config").is_file()
    assert env["GIT_TERMINAL_PROMPT"] == "0"


async def test_with_gh_a_clone_signs_in_through_it(tmp_path: Path) -> None:
    runner = Runner()
    await GitHub(tmp_path, run=runner, which=_which(gh=True)).clone("octo/app")
    (argv,) = runner.clones()
    assert "credential.https://github.com.helper=!/opt/gh auth git-credential" in argv
    assert argv.index("clone") > argv.index("credential.helper=")


async def test_a_folder_already_cloned_from_the_same_repository_is_opened(tmp_path: Path) -> None:
    _origin(tmp_path / "app", "git@github.com:Octo/App.git")
    runner = Runner()
    path, cloned = await GitHub(tmp_path, run=runner, which=_which(gh=False)).clone("octo/app")
    assert (path, cloned) == (tmp_path / "app", False)
    assert runner.clones() == []


async def test_a_folder_holding_something_else_is_left_and_the_next_name_used(
    tmp_path: Path,
) -> None:
    (tmp_path / "app").mkdir()
    (tmp_path / "app" / "notes.txt").write_text("mine")
    _origin(tmp_path / "app-2", "https://github.com/someone/app.git")
    runner = Runner()
    path, cloned = await GitHub(tmp_path, run=runner, which=_which(gh=False)).clone("octo/app")
    assert (path, cloned) == (tmp_path / "app-3", True)
    assert (tmp_path / "app" / "notes.txt").read_text() == "mine"


async def test_a_failed_clone_leaves_nothing_and_says_why(tmp_path: Path) -> None:
    runner = Runner(code=128)
    github = GitHub(tmp_path, run=runner, which=_which(gh=False))
    with pytest.raises(Problem) as raised:
        await github.clone("octo/missing")
    assert (raised.value.code, str(raised.value)) == ("clone_failed", "fatal: repository not found")
    assert os.listdir(tmp_path) == []


async def test_bad_input_never_reaches_git(tmp_path: Path) -> None:
    runner = Runner()
    github = GitHub(tmp_path, run=runner, which=_which(gh=True))
    for text in ("octo/..", "https://gitlab.com/octo/app", "--upload-pack=x/y"):
        with pytest.raises(Problem) as raised:
            await github.clone(text)
        assert raised.value.code == "bad_repo"
    assert runner.ran == []


async def test_repositories_come_from_gh_with_the_organizations(tmp_path: Path) -> None:
    async def run(argv: list[str], env: dict[str, str], timeout: float) -> tuple[int, str, str]:
        if argv[1:3] == ["api", "user/orgs"]:
            return 0, "acme\nbad;org\n", ""
        if argv[1:3] == ["repo", "list"]:
            owner = argv[3] if argv[3] != "--json" else "me"
            repo = {"nameWithOwner": f"{owner}/x", "updatedAt": f"2026-0{len(owner)}-01"}
            return 0, json.dumps([repo]), ""
        return 0, "", ""

    found = await GitHub(tmp_path, run=run, which=_which(gh=True)).repos()
    assert [repo["nameWithOwner"] for repo in found["repos"]] == ["acme/x", "me/x"]  # type: ignore[index]


async def test_without_gh_or_its_sign_in_there_is_no_list(tmp_path: Path) -> None:
    assert await GitHub(tmp_path, which=_which(gh=False)).repos() == {
        "gh": False, "signed_in": False, "repos": [],
    }  # fmt: skip

    async def signed_out(
        argv: list[str], env: dict[str, str], timeout: float
    ) -> tuple[int, str, str]:
        return 1, "", "not logged in"

    github = GitHub(tmp_path, run=signed_out, which=_which(gh=True))
    assert await github.repos() == {"gh": True, "signed_in": False, "repos": []}


async def test_a_name_that_leads_out_of_the_projects_folder_is_refused(tmp_path: Path) -> None:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (tmp_path / "Plural").mkdir()
    (tmp_path / "Plural" / "app").symlink_to(elsewhere)
    runner = Runner()
    with pytest.raises(Problem) as raised:
        await GitHub(tmp_path / "Plural", run=runner, which=_which(gh=False)).clone("octo/app")
    assert raised.value.code == "bad_repo"
    assert runner.clones() == []


async def test_a_clone_cut_short_is_not_taken_for_a_finished_one(tmp_path: Path) -> None:
    _origin(tmp_path / ".app.cloning", "https://github.com/octo/app.git")
    runner = Runner()
    path, cloned = await GitHub(tmp_path, run=runner, which=_which(gh=False)).clone("octo/app")
    assert (path, cloned) == (tmp_path / "app", True)
    assert os.listdir(tmp_path) == ["app"]
