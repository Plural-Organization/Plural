import os
import subprocess
from pathlib import Path

import pytest

from plural.daemon import worktrees
from plural.daemon.worktrees import WorktreeError


def run(folder: Path, *args: str) -> str:
    done = subprocess.run(
        ["git", "-C", str(folder), *args], check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


def gone(path: str | Path) -> bool:
    return not os.path.lexists(path)


def real(path: Path) -> str:
    return os.path.realpath(path)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    folder = tmp_path / "shop"
    (folder / "api").mkdir(parents=True)
    run(folder, "init", "-q", "-b", "main")
    run(folder, "config", "user.email", "dana@example.com")
    run(folder, "config", "user.name", "Dana")
    (folder / "api" / "app.py").write_text("print('one')\n")
    run(folder, "add", "-A")
    run(folder, "commit", "-q", "-m", "first")
    return folder


async def test_a_session_gets_a_folder_and_a_branch_of_its_own(tmp_path: Path, repo: Path) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo / "api")

    assert (made.repo, made.base, made.inside) == (real(repo), "main", "api")
    assert made.branch.startswith("plural/")
    assert made.workspace == Path(made.path) / "api"
    assert (made.workspace / "app.py").read_text() == "print('one')\n"
    assert run(Path(made.path), "branch", "--show-current") == made.branch
    # The note is found from any folder inside the worktree, and from nowhere else.
    assert worktrees.of(state, made.workspace) == made
    assert worktrees.of(state, repo) is None
    standing = await worktrees.standing(made)
    assert (standing.ahead, standing.dirty, standing.unmerged) == (0, False, False)


async def test_a_worktree_is_found_when_the_home_is_behind_a_link(
    tmp_path: Path, repo: Path
) -> None:
    (tmp_path / "disk").mkdir()
    home = tmp_path / "home"
    home.symlink_to(tmp_path / "disk", target_is_directory=True)
    made = await worktrees.create(home / "state", repo)
    # A session remembers the real name of the folder it runs in.
    assert worktrees.of(home / "state", made.workspace.resolve()) == made
    assert worktrees.of(home / "state", made.workspace) == made


async def test_a_folder_without_a_repository_or_a_commit_is_refused(tmp_path: Path) -> None:
    plain = tmp_path / "plain"
    plain.mkdir()
    with pytest.raises(WorktreeError) as refused:
        await worktrees.create(tmp_path / "state", plain)
    assert refused.value.code == "not_a_repository"
    run(plain, "init", "-q")
    with pytest.raises(WorktreeError) as refused:
        await worktrees.create(tmp_path / "state", plain)
    assert refused.value.code == "no_commits"


async def test_merging_commits_what_is_left_and_brings_it_to_the_base(
    tmp_path: Path, repo: Path
) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    (Path(made.path) / "api" / "app.py").write_text("print('two')\n")
    (Path(made.path) / "notes.md").write_text("new\n")
    assert (await worktrees.standing(made)).dirty

    assert await worktrees.merge(made, "Print two") == 1

    assert (repo / "api" / "app.py").read_text() == "print('two')\n"
    assert (repo / "notes.md").exists()
    assert run(repo, "log", "-1", "--format=%s") == "Print two"
    assert not (await worktrees.standing(made)).unmerged
    with pytest.raises(WorktreeError) as refused:
        await worktrees.merge(made, "again")
    assert refused.value.code == "nothing_to_merge"


async def test_a_merge_that_conflicts_leaves_the_repository_as_it_was(
    tmp_path: Path, repo: Path
) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    (Path(made.path) / "api" / "app.py").write_text("print('theirs')\n")
    (repo / "api" / "app.py").write_text("print('mine')\n")
    run(repo, "commit", "-qam", "mine")

    with pytest.raises(WorktreeError) as refused:
        await worktrees.merge(made, "Theirs")

    assert refused.value.code == "merge_refused"
    assert (repo / "api" / "app.py").read_text() == "print('mine')\n"
    assert run(repo, "status", "--porcelain") == ""
    # The session's work is still on its branch.
    assert (await worktrees.standing(made)).ahead == 1


async def test_merging_asks_for_the_base_branch_to_be_checked_out(
    tmp_path: Path, repo: Path
) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    (Path(made.path) / "notes.md").write_text("new\n")
    run(repo, "switch", "-q", "-c", "other")
    with pytest.raises(WorktreeError) as refused:
        await worktrees.merge(made, "Notes")
    assert refused.value.code == "other_branch"
    assert "switch it to main" in str(refused.value)


async def test_discarding_removes_the_folder_the_branch_and_the_note(
    tmp_path: Path, repo: Path
) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    (Path(made.path) / "notes.md").write_text("new\n")

    await worktrees.discard(state, made)

    assert gone(made.path)
    assert made.branch not in run(repo, "branch", "--list")
    assert worktrees.of(state, made.path) is None
    assert not (repo / "notes.md").exists()


async def test_deleting_a_session_keeps_work_that_is_not_merged(tmp_path: Path, repo: Path) -> None:
    state = tmp_path / "state"
    idle = await worktrees.create(state, repo)
    busy = await worktrees.create(state, repo)
    (Path(busy.path) / "notes.md").write_text("new\n")

    assert await worktrees.retire(state, idle)
    assert not await worktrees.retire(state, busy)

    assert gone(idle.path)
    assert (Path(busy.path) / "notes.md").exists()
    assert busy.branch in run(repo, "branch", "--list")
