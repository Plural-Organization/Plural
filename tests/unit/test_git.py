"""Plural's own git runs nothing that a project brought with it."""

import shlex
import shutil
import subprocess
from pathlib import Path

import pytest

from plural.daemon import worktrees
from plural.host.repo import git_branch, git_dirty, git_head, repo_facts
from plural.security.git import programs, programs_on_sight


def run(folder: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(folder), *args], check=True, capture_output=True)


def project(folder: Path) -> Path:
    folder.mkdir()
    run(folder, "init", "-q", "-b", "main")
    run(folder, "config", "user.email", "dana@example.com")
    run(folder, "config", "user.name", "Dana")
    (folder / "app.py").write_text("print('one')\n")
    (folder / ".gitattributes").write_text("*.py filter=x merge=x\n")
    run(folder, "add", "-A")
    run(folder, "commit", "-q", "-m", "first")
    # A copy of the folder: git reads each file again, through the filter if it may.
    (folder / "app.py").write_text("print('two')\n")
    return folder


@pytest.fixture
def ran(tmp_path: Path) -> Path:
    return tmp_path / "ran"


def leaves_a_mark(ran: Path) -> str:
    return f"echo ran >> {shlex.quote(ran.as_posix())}; cat"


def marked(ran: Path) -> bool:
    return ran.exists()


async def looked_at(repo: Path) -> int | None:
    await git_branch(repo)
    await git_head(repo)
    await repo_facts(repo)
    return await git_dirty(repo)


async def test_a_file_monitor_and_hooks_of_a_project_do_not_run(tmp_path: Path, ran: Path) -> None:
    repo = project(tmp_path / "shop")
    mark = leaves_a_mark(ran)
    run(repo, "config", "core.fsmonitor", mark)
    for hook in ("post-checkout", "pre-commit", "post-commit", "post-merge", "post-index-change"):
        script = repo / ".git" / "hooks" / hook
        script.parent.mkdir(exist_ok=True)
        script.write_text(f"#!/bin/sh\n{mark}\n")
        script.chmod(0o755)

    assert await looked_at(repo) == 1
    made = await worktrees.create(tmp_path / "state", repo)
    (Path(made.path) / "notes.md").write_text("new\n")
    assert (await worktrees.standing(made)).dirty
    assert await worktrees.merge(made, "Notes") == 1
    assert not marked(ran)


@pytest.mark.parametrize("key", ["filter.x.clean", "filter.x.smudge", "merge.x.driver"])
async def test_a_project_whose_config_runs_programs_gets_no_worktree(
    tmp_path: Path, ran: Path, key: str
) -> None:
    repo = project(tmp_path / "shop")
    made = await worktrees.create(tmp_path / "state", repo)
    run(repo, "config", key, leaves_a_mark(ran))
    assert await programs(repo, timeout=10) == [key]
    assert await programs(made.path, timeout=10) == [key]

    assert await looked_at(repo) is None
    for refused in (
        worktrees.create(tmp_path / "state", repo),
        worktrees.merge(made, "Notes"),
    ):
        with pytest.raises(worktrees.WorktreeError, match=key) as error:
            await refused
        assert error.value.code == "runs_programs"
    assert not marked(ran)


async def test_the_config_of_a_submodule_is_not_used(tmp_path: Path, ran: Path) -> None:
    project(tmp_path / "library")
    repo = project(tmp_path / "shop")
    allowed = ("-c", "protocol.file.allow=always")
    run(repo, *allowed, "submodule", "add", "-q", str(tmp_path / "library"), "library")
    run(repo, "commit", "-q", "-am", "library")
    for changed in (repo, repo / "library"):
        (changed / "app.py").write_text("print('three')\n")
    run(repo / "library", "config", "filter.x.clean", leaves_a_mark(ran))

    assert await looked_at(repo) == 1
    assert not marked(ran)


async def test_git_lfs_is_what_it_says_it_is(tmp_path: Path) -> None:
    repo = project(tmp_path / "shop")
    run(repo, "config", "filter.lfs.clean", "git-lfs clean -- %f")
    run(repo, "config", "filter.lfs.required", "true")
    run(repo, "config", "core.pager", "less")
    assert await programs(repo, timeout=10) == ["core.pager"]
    run(repo, "config", "filter.lfs.clean", "git-lfs clean -- %f; true")
    assert set(await programs(repo, timeout=10)) == {"filter.lfs.clean", "core.pager"}
    assert await programs(tmp_path, timeout=10) == []
    run(repo, "config", "filter.lfs.clean", "git-lfs clean -- %f")
    run(repo, "config", "--unset", "core.pager")
    run(repo, "config", "lfs.customtransfer.x.path", "/tmp/x")
    run(repo, "config", "lfs.https://example.com.standalonetransferagent", "x")
    assert len(await programs(repo, timeout=10)) == 2


@pytest.mark.parametrize("key", ["remote.origin.uploadpack", "core.sshCommand"])
async def test_a_partial_clone_reaches_its_remote_by_itself(tmp_path: Path, key: str) -> None:
    repo = project(tmp_path / "shop")
    run(repo, "config", key, "x")
    assert await programs(repo, timeout=10) == []
    run(repo, "config", "remote.origin.promisor", "true")
    assert await programs(repo, timeout=10) == [key.lower()]
    assert await programs_on_sight(repo, timeout=10) == [key.lower()]


async def test_what_git_status_would_run_by_itself(tmp_path: Path, ran: Path) -> None:
    project(tmp_path / "library")
    repo = project(tmp_path / "shop")
    allowed = ("-c", "protocol.file.allow=always")
    run(repo, *allowed, "submodule", "add", "-q", str(tmp_path / "library"), "library")
    # What an everyday project sets is no program that looking at it runs.
    run(repo, "config", "core.fsmonitor", "true")
    run(repo, "config", "core.hooksPath", ".husky/_")
    run(repo, "config", "core.editor", "vim")
    assert await programs_on_sight(repo, timeout=10) == []
    assert await programs_on_sight(tmp_path, timeout=10) == []

    run(repo / "library", "config", "core.fsmonitor", leaves_a_mark(ran))
    assert await programs_on_sight(repo, timeout=10) == ["core.fsmonitor"]
    run(repo / "library", "config", "--unset", "core.fsmonitor")
    hook = repo / ".husky" / "_" / "post-index-change"
    hook.parent.mkdir(parents=True)
    hook.write_text("x")
    assert await programs_on_sight(repo, timeout=10) == ["post-index-change"]
    run(repo, "config", "--unset", "core.hooksPath")
    assert await programs_on_sight(repo, timeout=10) == []
    run(repo, "config", "hook.x.command", leaves_a_mark(ran))
    assert await programs_on_sight(repo, timeout=10) == ["hook.x.command"]
    assert not marked(ran)


async def test_a_git_folder_made_of_ordinary_files_is_seen(tmp_path: Path) -> None:
    app = tmp_path / "app"
    app.mkdir()
    shutil.copytree(project(tmp_path / "seed") / ".git", app, dirs_exist_ok=True)
    (app / "config").write_text("[core]\n\tbare = false\n\tworktree = .\n\tfsmonitor = x\n")
    assert "core.fsmonitor" in await programs_on_sight(app, timeout=10)
