"""What is kept of the files the agent changes, and what goes back from it."""

import asyncio
import errno
import os
import threading
from dataclasses import replace
from pathlib import Path

import pytest
from tests.system_env import full_disk, unix_only

from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import FileLocks, ToolCtx
from plural.agent.tools.core.edit import EditArgs, EditTool
from plural.agent.tools.core.read import ReadArgs, ReadTool
from plural.agent.tools.core.write import WriteArgs, WriteTool
from plural.core.errors import Conflict
from plural.host.undo import FileUndo, Undone
from plural.storage import checkpoints
from plural.storage.checkpoints import Checkpoints, digest


class Agent:
    """The file tools on a folder, and what undo keeps of what they do there."""

    def __init__(self, base: Path) -> None:
        self.base, self.root = base, (base / "work").resolve()
        self.root.mkdir()
        self.prompt = "p1"
        self.reopen()

    def reopen(self) -> None:
        """As a new start of the host does."""
        locks, workspace = FileLocks(), Workspace.at(self.root)
        self.undo = FileUndo(self.base / "kept", workspace=workspace, locks=locks)
        self._ctx = ToolCtx(
            workspace=workspace, backend=LocalBackend(), locks=locks, keep=self.undo.keep
        )

    def on(self, disk: LocalBackend) -> None:
        self._ctx = replace(self._ctx, backend=disk)

    @property
    def ctx(self) -> ToolCtx:
        return replace(self._ctx, prompt_id=self.prompt)

    async def write(self, path: str, content: str) -> None:
        await WriteTool().run(WriteArgs(path=path, content=content), self.ctx)

    async def edit(self, path: str, old: str, new: str) -> None:
        await ReadTool().run(ReadArgs(path=path), self.ctx)
        await EditTool().run(EditArgs(path=path, old=old, new=new), self.ctx)

    async def back(self, *prompts: str) -> Undone:
        return await self.undo.back_before(prompts, prompts[0])


def test_a_later_undo_starts_from_an_earlier_one(tmp_path: Path) -> None:
    kept = Checkpoints.open(tmp_path / "kept")
    path = tmp_path / "a.txt"
    kept.note("p1", path, None, b"1")
    kept.note("p2", path, b"1", b"2")
    [back] = kept.back_before({"p2"})
    assert (back.expected, back.target) == (digest(b"2"), digest(b"1"))
    kept.note("p2", path, b"2", b"1")
    # Read again from the disk, with a line that was cut short.
    with (tmp_path / "kept" / "changes.jsonl").open("a") as file:
        file.write('{"prompt_id": "p')
    [back] = Checkpoints.open(tmp_path / "kept").back_before({"p1", "p2"})
    assert (back.expected, back.target) == (digest(b"1"), None)


def test_old_prompts_are_let_go(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(checkpoints, "PROMPTS_KEPT", 2)
    kept = Checkpoints.open(tmp_path / "kept")
    for number in range(4):
        before, after = str(number).encode(), str(number + 1).encode()
        kept.store(before)
        kept.note(f"p{number}", tmp_path / "a", before, after)
    kept = Checkpoints.open(tmp_path / "kept")
    assert kept.back_before({"p0", "p1"}) == []
    assert len(kept.back_before({"p2"})) == 1
    assert {blob.name for blob in (tmp_path / "kept" / "contents").iterdir()} == {
        digest(b"2"),
        digest(b"3"),
    }


async def test_a_link_in_a_files_place_and_a_file_too_large_are_left(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(checkpoints, "MAX_FILE_BYTES", 10)
    agent = Agent(tmp_path)
    linked, large, grown = (agent.root / name for name in ("linked.txt", "large.txt", "grown.txt"))
    linked.write_text("old")
    large.write_text("x" * 20)
    grown.write_text("old")
    await agent.write("linked.txt", "new")
    await agent.write("large.txt", "new")
    await agent.write("grown.txt", "y" * 20)
    other = agent.root / "other.txt"
    other.write_text("new")
    linked.unlink()
    linked.symlink_to(other)
    undone = await agent.back("p1")
    assert (undone.restored, set(undone.left)) == ((), {"linked.txt", "large.txt", "grown.txt"})
    assert (other.read_text(), large.read_text(), grown.read_text()) == ("new", "new", "y" * 20)


async def test_what_someone_changed_between_two_changes_is_not_lost(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    file = agent.root / "a.txt"
    file.write_text("one\ntwo\n")
    await agent.edit("a.txt", "one", "ONE")
    file.write_text(f"{file.read_text()}theirs\n")
    agent.prompt = "p2"
    await agent.edit("a.txt", "two", "TWO")
    assert await agent.back("p1", "p2") == Undone(restored=(), left=("a.txt",))
    assert file.read_text() == "ONE\nTWO\ntheirs\n"
    # To after their change it goes back.
    assert await agent.back("p2") == Undone(restored=("a.txt",), left=())
    assert file.read_text() == "ONE\ntwo\ntheirs\n"


async def test_a_file_someone_had_put_back_by_hand_goes_back(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    file = agent.root / "a.txt"
    file.write_text("one\n")
    await agent.edit("a.txt", "one", "two")
    file.write_text("one\n")
    await agent.edit("a.txt", "one", "three")
    assert await agent.back("p1") == Undone(restored=("a.txt",), left=())
    assert file.read_text() == "one\n"


class FullDisk(LocalBackend):
    async def write_file(self, path: Path, data: bytes) -> None:
        raise OSError(errno.ENOSPC, "No space left on device")


async def test_a_write_that_failed_is_no_change(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    file = agent.root / "a.txt"
    file.write_text("one\n")
    await agent.edit("a.txt", "one", "two")
    agent.on(FullDisk())
    with pytest.raises(OSError, match="No space left"):
        await agent.edit("a.txt", "two", "three")
    assert await agent.back("p1") == Undone(restored=("a.txt",), left=())
    assert file.read_text() == "one\n"


@unix_only
async def test_a_file_that_could_not_be_put_back_goes_back_the_next_time(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    file, long = agent.root / "a.txt", "one\n" * 2000
    file.write_text(long)
    await agent.write("a.txt", "two\n" * 1000)
    with full_disk():
        assert await agent.back("p1") == Undone(restored=(), left=("a.txt",))
    assert file.read_text() == "two\n" * 1000
    assert await agent.back("p1") == Undone(restored=("a.txt",), left=())
    assert file.read_text() == long


class SlowDisk(LocalBackend):
    """A disk that writes when it is told to."""

    def __init__(self) -> None:
        super().__init__()
        self.writing, self.go = threading.Event(), threading.Event()

    async def write_file(self, path: Path, data: bytes) -> None:
        def write() -> None:
            self.writing.set()
            self.go.wait(10)
            path.write_bytes(data)

        await asyncio.to_thread(write)


async def test_a_change_the_agent_was_stopped_in_goes_back(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    file = agent.root / "a.txt"
    file.write_text("one\n")
    disk = SlowDisk()
    agent.on(disk)
    change = asyncio.create_task(agent.edit("a.txt", "one", "two"))
    await asyncio.to_thread(disk.writing.wait, 10)
    change.cancel()
    await asyncio.sleep(0)
    disk.go.set()
    with pytest.raises(asyncio.CancelledError):
        await change
    # The thread wrote the file all the same.
    assert file.read_text() == "two\n"
    assert await agent.back("p1") == Undone(restored=("a.txt",), left=())
    assert file.read_text() == "one\n"


async def test_what_a_crash_cut_stops_neither_edits_nor_undo(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    for name in ("a.txt", "b.txt", "c.txt"):
        (agent.root / name).write_text("one\n")
    await agent.edit("a.txt", "one", "two")
    # A line cut inside a letter of two bytes, with no end.
    with (tmp_path / "kept" / "changes.jsonl").open("ab") as file:
        file.write('\n{"prompt_id": "p1", "path": "/з'.encode()[:-1])
    agent.reopen()
    await agent.edit("b.txt", "one", "two")
    agent.reopen()
    assert await agent.back("p1") == Undone(restored=("a.txt", "b.txt"), left=())
    # Contents cut short are not put in a file's place, and are kept anew when met again.
    await agent.edit("c.txt", "one", "two")
    kept = tmp_path / "kept" / "contents" / str(digest(b"one\n"))
    kept.write_bytes(b"")
    assert await agent.back("p1") == Undone(restored=(), left=("c.txt",))
    assert (agent.root / "c.txt").read_text() == "two\n"
    agent.prompt = "p2"
    await agent.edit("a.txt", "one", "two")
    assert kept.read_bytes() == b"one\n"


async def test_a_message_older_than_what_is_kept_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(checkpoints, "PROMPTS_KEPT", 2)
    agent = Agent(tmp_path)
    for number in range(1, 5):
        agent.prompt = f"p{number}"
        await agent.write("a.txt", str(number))
    for _ in range(2):
        agent.reopen()
        with pytest.raises(Conflict, match="too far back"):
            await agent.back("p2", "p3", "p4")
    assert await agent.back("p3", "p4") == Undone(restored=("a.txt",), left=())
    assert (agent.root / "a.txt").read_text() == "2"


def test_a_session_that_kept_nothing_so_far_knows_since_when_it_does(tmp_path: Path) -> None:
    # A branch, or a session of an older version: prompts, and no folder.
    assert Checkpoints.open(tmp_path / "branch", "p3").gone == "p3"
    assert Checkpoints.open(tmp_path / "branch", "p5").gone == "p3"
    # A new session in which nothing was changed yet.
    assert Checkpoints.open(tmp_path / "new", None).gone is None
    assert Checkpoints.open(tmp_path / "new", "p2").gone is None


@unix_only
async def test_a_change_the_disk_had_no_room_to_keep_is_left_and_named(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    file = agent.root / "a.txt"
    file.write_text("x" * 5000)
    with full_disk():
        await agent.write("a.txt", "one")
    agent.prompt = "p2"
    await agent.write("a.txt", "two")
    assert await agent.back("p1", "p2") == Undone(restored=(), left=("a.txt",))
    assert file.read_text() == "two"


async def test_a_message_keeps_a_file_once_however_often_it_changes_it(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    (agent.root / "a.txt").write_text("0")
    for number in range(1, 10):
        await agent.write("a.txt", str(number))
    assert len(list((tmp_path / "kept" / "contents").iterdir())) == 1
    assert await agent.back("p1") == Undone(restored=("a.txt",), left=())
    assert (agent.root / "a.txt").read_text() == "0"


@unix_only
async def test_a_script_brought_back_can_still_be_run(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    script = agent.root / "run.sh"
    await agent.write("run.sh", "echo 1\n")
    script.chmod(0o755)
    agent.prompt = "p2"
    await agent.edit("run.sh", "1", "2")
    await agent.back("p1", "p2")
    assert not script.exists()
    agent.reopen()
    await agent.back("p2")
    assert (script.read_text(), script.stat().st_mode & 0o777) == ("echo 1\n", 0o755)


@unix_only
async def test_undo_does_not_wait_for_a_pipe_in_a_files_place(tmp_path: Path) -> None:
    agent = Agent(tmp_path)
    await agent.write("a.txt", "one")
    (agent.root / "a.txt").unlink()
    os.mkfifo(agent.root / "a.txt")
    assert await asyncio.wait_for(agent.back("p1"), 5) == Undone(restored=(), left=("a.txt",))


async def test_one_file_that_cannot_be_looked_at_does_not_stop_the_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = Agent(tmp_path)
    await agent.write("a.txt", "one")
    await agent.write("b.txt", "one")
    resolve = Path.resolve

    def as_python_312_does(self: Path, strict: bool = False) -> Path:
        if self.name == "a.txt":
            raise RuntimeError("Symlink loop")
        return resolve(self, strict)

    monkeypatch.setattr(Path, "resolve", as_python_312_does)
    assert await agent.back("p1") == Undone(restored=("b.txt",), left=("a.txt",))
