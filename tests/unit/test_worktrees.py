import asyncio
import json
import os
import shutil
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

import pytest
from typer.testing import CliRunner

from plural.agent_setup import AgentSetup, Choice
from plural.cli.main import app
from plural.daemon import worktrees
from plural.daemon.operations import Operations, Problem
from plural.daemon.remote.commands import RemoteCommands
from plural.daemon.remote.store import Project, RemoteState, RemoteStore
from plural.daemon.rooms import Room, RoomError, Rooms
from plural.daemon.worktrees import Worktree, WorktreeError
from plural.protocol.events import ParticipantJoined
from plural.protocol.models import Participant, Role
from plural.storage.session_lock import SessionLock
from plural.storage.sessions import fork_session, session_path
from plural.storage.sqlite_store import SqliteEventStore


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
    assert str(refused.value) == "it conflicts with main in api/app.py"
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


async def test_discarding_removes_the_folder_and_the_branch(tmp_path: Path, repo: Path) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    (Path(made.path) / "notes.md").write_text("new\n")

    await worktrees.discard(state, made)

    assert gone(made.path)
    assert made.branch not in run(repo, "branch", "--list")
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


def commit(folder: str | Path, name: str) -> str:
    (Path(folder) / name).write_text(f"{name}\n")
    run(Path(folder), "add", "-A")
    # A submodule does not take the name from the repository around it.
    who = ("-c", "user.name=Dana", "-c", "user.email=dana@example.com")
    run(Path(folder), *who, "commit", "-q", "-m", name)
    return run(Path(folder), "rev-parse", "HEAD")


async def test_work_is_kept_when_its_base_is_gone(tmp_path: Path, repo: Path) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    commit(made.path, "notes.md")
    run(repo, "branch", "-m", "main", "trunk")

    standing = await worktrees.standing(made)
    assert (standing.ahead, standing.unknown, standing.unmerged) == (1, True, True)
    assert not await worktrees.retire(state, made)
    assert (Path(made.path) / "notes.md").exists()
    # What another branch holds is not lost, whatever became of the base.
    run(repo, "merge", "-q", made.branch)
    assert await worktrees.retire(state, made)


async def test_work_left_on_the_sessions_own_branch_is_kept(tmp_path: Path, repo: Path) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    commit(made.path, "notes.md")
    run(Path(made.path), "switch", "-q", "-c", "other", "main")

    assert (await worktrees.standing(made)).ahead == 1
    assert not await worktrees.retire(state, made)
    assert made.branch in run(repo, "branch", "--list")


async def test_a_commit_on_no_branch_is_kept(tmp_path: Path, repo: Path) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    run(Path(made.path), "switch", "-q", "--detach")
    commit(made.path, "notes.md")
    assert not await worktrees.retire(state, made)
    # Also when the folder was moved away: git still knows where it was.
    shutil.move(made.path, tmp_path / "moved")
    assert not await worktrees.retire(state, made)
    run(tmp_path / "moved", "rev-parse", "HEAD")


async def test_the_branch_of_a_folder_that_is_gone_is_judged_too(
    tmp_path: Path, repo: Path
) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    commit(made.path, "notes.md")
    shutil.rmtree(made.path)

    standing = await worktrees.standing(made)
    assert (standing.gone, standing.ahead) == (True, 1)
    assert not await worktrees.retire(state, made)
    assert made.branch in run(repo, "branch", "--list")
    run(repo, "merge", "-q", made.branch)
    assert await worktrees.retire(state, made)
    assert made.branch not in run(repo, "branch", "--list")


async def test_files_the_config_hides_are_kept(tmp_path: Path, repo: Path) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    run(repo, "config", "status.showUntrackedFiles", "no")
    (Path(made.path) / "notes.md").write_text("new\n")
    assert (await worktrees.standing(made)).dirty
    assert not await worktrees.retire(state, made)
    assert (Path(made.path) / "notes.md").exists()


async def test_what_git_cannot_say_is_not_taken_for_nothing(tmp_path: Path, repo: Path) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    shutil.move(repo, tmp_path / "moved")
    standing = await worktrees.standing(made)
    assert (standing.unknown, standing.dirty) == (True, True)
    assert not await worktrees.retire(state, made)
    assert not gone(made.path)


async def test_a_tag_named_like_the_base_changes_nothing(tmp_path: Path, repo: Path) -> None:
    run(repo, "tag", "main")
    made = await worktrees.create(tmp_path / "state", repo)
    assert made.base == "main"
    commit(repo, "ours.md")
    (Path(made.path) / "notes.md").write_text("new\n")
    assert await worktrees.merge(made, "Notes") == 1
    assert not (await worktrees.standing(made)).unmerged


async def test_a_worktree_git_will_not_remove_is_kept(tmp_path: Path, repo: Path) -> None:
    part = tmp_path / "part"
    shutil.copytree(repo, part)
    run(repo, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", str(part), "part")
    run(repo, "commit", "-q", "-m", "part")
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    run(
        Path(made.path),
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "--quiet",
        "update",
        "--init",
    )
    commit(Path(made.path) / "part", "only-here.md")
    run(Path(made.path), "config", "submodule.part.ignore", "all")

    assert not await worktrees.retire(state, made)
    assert (Path(made.path) / "part" / "only-here.md").exists()
    assert made.branch in run(repo, "branch", "--list")


async def refusal(made: Worktree) -> tuple[str, str]:
    with pytest.raises(WorktreeError) as refused:
        await worktrees.merge(made, "Notes")
    return refused.value.code, str(refused.value)


async def test_the_persons_own_merge_is_left_alone(tmp_path: Path, repo: Path) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    (Path(made.path) / "notes.md").write_text("new\n")
    run(repo, "switch", "-q", "-c", "feature")
    commit(repo, "feature.md")
    run(repo, "switch", "-q", "main")
    run(repo, "merge", "-q", "--no-ff", "--no-commit", "feature")

    assert (await refusal(made))[0] == "merge_unfinished"

    assert run(repo, "rev-parse", "MERGE_HEAD") == run(repo, "rev-parse", "feature")
    assert (repo / "feature.md").exists()
    # Refused before anything was committed for the session.
    assert (await worktrees.standing(made)).dirty


async def test_a_merge_the_session_has_not_finished_is_not_committed(
    tmp_path: Path, repo: Path
) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    commit(made.path, "notes.md")
    commit(repo, "ours.md")
    run(Path(made.path), "merge", "-q", "--no-commit", "main")
    assert (await refusal(made))[0] == "merge_unfinished"


async def test_sessions_merged_at_once_all_arrive(tmp_path: Path, repo: Path) -> None:
    sessions = [await worktrees.create(tmp_path / "state", repo) for _ in range(4)]
    for number, made in enumerate(sessions):
        (Path(made.path) / f"{number}.md").write_text("new\n")
    assert await asyncio.gather(*(worktrees.merge(made, "Notes") for made in sessions)) == [1] * 4
    assert run(repo, "ls-files", "*.md").split() == ["0.md", "1.md", "2.md", "3.md"]
    assert run(repo, "status", "--porcelain") == ""


async def test_what_the_folder_is_at_is_merged(tmp_path: Path, repo: Path) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    commit(made.path, "first.md")
    run(Path(made.path), "switch", "-q", "-c", "fix/login")
    commit(made.path, "second.md")
    commit(repo, "ours.md")

    assert await worktrees.merge(made, "Notes") == 2

    assert (repo / "first.md").exists()
    assert (repo / "second.md").exists()
    assert run(repo, "log", "-1", "--format=%s") == "Merge branch 'fix/login'"
    # Work left on the session's own branch is said to be there, not taken for merged.
    run(Path(made.path), "switch", "-q", made.branch)
    commit(made.path, "third.md")
    run(Path(made.path), "switch", "-q", "fix/login")
    assert made.branch in (await refusal(made))[1]


async def test_a_merge_the_config_leaves_uncommitted_is_committed(
    tmp_path: Path, repo: Path
) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    commit(made.path, "notes.md")
    run(repo, "config", "branch.main.mergeoptions", "--squash")
    assert await worktrees.merge(made, "Notes") == 1
    assert not (await worktrees.standing(made)).unmerged


async def test_a_repository_made_inside_the_worktree_is_named(tmp_path: Path, repo: Path) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    run(repo, "config", "status.showUntrackedFiles", "no")
    inner = Path(made.path) / "new app"
    inner.mkdir()
    run(inner, "init", "-q")
    before = run(Path(made.path), "rev-parse", "HEAD")
    code, said = await refusal(made)
    assert (code, "new app" in said) == ("nested_repository", True)
    assert run(Path(made.path), "rev-parse", "HEAD") == before


async def test_a_refused_merge_names_the_files_in_the_way(tmp_path: Path, repo: Path) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    commit(made.path, "notes.md")
    (repo / "notes.md").write_text("the person's\n")
    code, said = await refusal(made)
    assert code == "merge_refused"
    assert said.endswith("are in the way: notes.md")
    assert (repo / "notes.md").read_text() == "the person's\n"


async def test_a_base_that_is_gone_is_said_to_be(tmp_path: Path, repo: Path) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    commit(made.path, "notes.md")
    run(repo, "branch", "-m", "main", "trunk")
    assert (await refusal(made))[0] == "base_gone"


FIRST, SECOND = "r_first", "r_second"


async def two_sessions(state: Path, made: Worktree) -> Operations:
    """A session in the worktree and a copy of it, as a fork or an edited prompt makes one."""
    at = datetime(2026, 12, 19, 12, 0, tzinfo=UTC)
    store = await SqliteEventStore.open(session_path(state, FIRST))
    host = Participant(id="p_host", name="vlad", role=Role.HOST, connected=True)
    await store.append(ParticipantJoined(participant=host), event_id="e1", ts=at, actor_id=host.id)
    await store.set_meta("workspace", str(made.workspace))
    await store.close()
    fork_session(state, FIRST, SECOND, now=at, title="Another way")
    return Operations(state, Rooms(["false"], warm=False), cast("AgentSetup", object()))


async def test_a_worktree_goes_with_its_last_session(tmp_path: Path, repo: Path) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    ops = await two_sessions(state, made)
    await ops.delete_session(FIRST)
    assert not gone(made.path)
    await ops.delete_session(SECOND)
    assert gone(made.path)


async def test_discarding_is_refused_while_others_use_the_worktree(
    tmp_path: Path, repo: Path
) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    ops = await two_sessions(state, made)
    with pytest.raises(Problem, match="Another way") as refused:
        await ops.discard_worktree(FIRST)
    assert refused.value.code == "worktree_shared"
    await ops.delete_session(SECOND)
    # A host the daemon did not start serves it.
    held = SessionLock.take(session_path(state, FIRST))
    with pytest.raises(Problem) as refused:
        await ops.discard_worktree(FIRST)
    assert refused.value.code == "session_busy"
    held.release()
    assert not gone(made.path)
    await ops.discard_worktree(FIRST)
    assert gone(made.path)


def test_the_rm_command_clears_the_worktree_away_too(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, repo: Path
) -> None:
    state = tmp_path / "state"
    monkeypatch.setenv("PLURAL_DATA_DIR", str(state))
    made = asyncio.run(worktrees.create(state, repo))
    asyncio.run(two_sessions(state, made))
    assert CliRunner().invoke(app, ["rm", FIRST, "--yes"]).exit_code == 0
    assert not gone(made.path)
    assert CliRunner().invoke(app, ["rm", SECOND, "--yes"]).exit_code == 0
    assert gone(made.path)


def left_behind(state: Path, repo: Path) -> tuple[list[str], str, int]:
    folder = state / "worktrees"
    return (
        [path.name for path in folder.iterdir()] if folder.exists() else [],
        run(repo, "branch", "--list", "plural*"),
        len(run(repo, "worktree", "list").splitlines()) - 1,
    )


async def test_a_worktree_that_takes_too_long_leaves_nothing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, repo: Path
) -> None:
    monkeypatch.setattr(worktrees, "CHECKOUT_TIMEOUT_S", 0.0)
    with pytest.raises(WorktreeError) as refused:
        await worktrees.create(tmp_path / "state", repo)
    assert refused.value.code == "git_timeout"
    assert left_behind(tmp_path / "state", repo) == ([], "", 0)


async def test_a_folder_that_is_not_committed_is_refused(tmp_path: Path, repo: Path) -> None:
    (repo / "new-app").mkdir()
    (repo / "new-app" / "main.py").write_text("new\n")
    with pytest.raises(WorktreeError, match="new-app") as refused:
        await worktrees.create(tmp_path / "state", repo / "new-app")
    assert refused.value.code == "folder_not_committed"
    assert left_behind(tmp_path / "state", repo) == ([], "", 0)


async def test_a_branch_named_plural_is_no_obstacle(tmp_path: Path, repo: Path) -> None:
    run(repo, "branch", "plural")
    made = await worktrees.create(tmp_path / "state", repo)
    assert made.branch.startswith("plural-")
    commit(made.path, "notes.md")
    assert await worktrees.merge(made, "Notes") == 1


async def test_a_start_that_is_broken_off_leaves_nothing(tmp_path: Path, repo: Path) -> None:
    class Slow(Rooms):
        async def start(self, *_: object, **__: object) -> Room:
            begun.set()
            await asyncio.sleep(60)
            raise AssertionError

    class Agent:
        def config(self, _: Choice) -> None: ...

    begun = asyncio.Event()
    ops = Operations(tmp_path / "state", Slow(["false"], warm=False), cast("AgentSetup", Agent()))
    choice = Choice(preset="demo")
    asked = asyncio.create_task(ops.start(repo, None, name="me", choice=choice, worktree=True))
    await begun.wait()
    asked.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asked
    assert left_behind(tmp_path / "state", repo) == ([], "", 0)


@pytest.mark.parametrize("shared", [True, False])
async def test_a_paired_device_uses_a_session_whose_repository_is_shared(
    tmp_path: Path, repo: Path, shared: bool
) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    ops = await two_sessions(state, made)
    folder = made.repo if shared else str(tmp_path / "other")

    class Store:
        def load(self) -> RemoteState:
            return RemoteState(projects=(Project(id="p_1", path=folder),))

    commands = RemoteCommands(ops, cast("RemoteStore", Store()))
    listed = cast("dict[str, list[object]]", await commands.run("sessions.list", {}, name="me"))
    assert len(listed["sessions"]) == (2 if shared else 0)
    # Neither runs; of the one that is not shared the device does not even learn that.
    with pytest.raises(Problem) as refused:
        await commands.run("rooms.stop", {"room": FIRST}, name="me")
    assert refused.value.code == ("no_room" if shared else "no_session")


async def test_a_session_in_a_worktree_is_told_whose_notes_to_keep(
    tmp_path: Path, repo: Path
) -> None:
    told: list[object] = []

    class Told(Rooms):
        async def start(self, *_: object, **given: object) -> Room:
            told.append(given["notes_in"])
            raise RoomError("host_failed", "enough")

    class Agent:
        def config(self, _: object) -> None: ...
        def current(self) -> None: ...

    state = tmp_path / "state"
    made = await worktrees.create(state, repo / "api")
    await two_sessions(state, made)
    ops = Operations(state, Told(["false"], warm=False), cast("AgentSetup", Agent()))
    choice = Choice(preset="demo")
    with pytest.raises(Problem):
        await ops.start(repo / "api", None, name="me", choice=choice, worktree=True)
    with pytest.raises(Problem):
        await ops.resume(FIRST, name="me", here=True)
    with pytest.raises(Problem):
        await ops.start(repo, None, name="me", choice=choice)
    assert told == [Path(real(repo)) / "api", Path(real(repo)) / "api", None]


async def test_the_chat_of_a_discarded_worktree_stays_with_its_project(
    tmp_path: Path, repo: Path
) -> None:
    state = tmp_path / "state"
    made = await worktrees.create(state, repo)
    ops = await two_sessions(state, made)
    await worktrees.discard(state, made)

    rows = await ops.sessions(project=lambda folder: {"path": str(folder)})

    assert [row["available"] for row in rows] == [False, False]
    assert [row["worktree"] for row in rows] == [
        {"branch": made.branch, "base": "main", "repo": {"path": made.repo}}
    ] * 2
    assert "project" not in rows[0]
    # There is nothing to merge or discard in it any more.
    with pytest.raises(Problem) as refused:
        await ops.worktree(FIRST)
    assert refused.value.code == "no_worktree"
    await ops.delete_session(FIRST)
    assert worktrees.of(state, made.path) is not None
    await ops.delete_session(SECOND)
    assert left_behind(state, repo) == ([], "", 0)


async def test_a_note_is_readable_by_a_version_from_before(tmp_path: Path, repo: Path) -> None:
    made = await worktrees.create(tmp_path / "state", repo)
    note = json.loads(
        (tmp_path / "state" / "worktrees" / f"{Path(made.path).name}.json").read_text()
    )
    assert set(note) == {"path", "repo", "branch", "base", "inside"}
