"""What is kept of the files the agent changes, and what goes back from it."""

from pathlib import Path

import pytest

from plural.agent.sandbox.base import Workspace
from plural.agent.tools.base import FileLocks
from plural.host.undo import FileUndo
from plural.storage import checkpoints
from plural.storage.checkpoints import Checkpoints, digest


def test_a_later_undo_starts_from_an_earlier_one(tmp_path: Path) -> None:
    kept = Checkpoints.open(tmp_path / "kept")
    path = tmp_path / "a.txt"
    kept.keep("p1", path, None, b"1")
    kept.keep("p2", path, b"1", b"2")
    [back] = kept.back_before({"p2"})
    assert (back.expected, back.target) == (digest(b"2"), digest(b"1"))
    kept.keep("p2", path, b"2", b"1")
    # Read again from the disk, with a line that was cut short.
    with (tmp_path / "kept" / "changes.jsonl").open("a") as file:
        file.write('{"prompt_id": "p')
    [back] = Checkpoints.open(tmp_path / "kept").back_before({"p1", "p2"})
    assert (back.expected, back.target) == (digest(b"1"), None)


def test_old_prompts_are_let_go(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(checkpoints, "PROMPTS_KEPT", 2)
    kept = Checkpoints.open(tmp_path / "kept")
    for number in range(4):
        kept.keep(f"p{number}", tmp_path / "a", str(number).encode(), str(number + 1).encode())
    kept = Checkpoints.open(tmp_path / "kept")
    assert kept.back_before({"p0", "p1"}) == []
    assert len(kept.back_before({"p2"})) == 1
    assert {blob.name for blob in (tmp_path / "kept" / "contents").iterdir()} == {
        digest(b"2"),
        digest(b"3"),
        digest(b"4"),
    }


async def test_a_link_in_a_files_place_and_a_file_too_large_are_left(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(checkpoints, "MAX_FILE_BYTES", 10)
    root = (tmp_path / "work").resolve()
    root.mkdir()
    undo = FileUndo(
        tmp_path / "kept", workspace=Workspace.at(root), locks=FileLocks(), prompt_id=lambda: "p1"
    )
    other = root / "other.txt"
    other.write_bytes(b"new")
    await undo.keep(root / "linked.txt", b"old", b"new")
    (root / "linked.txt").symlink_to(other)
    await undo.keep(root / "large.txt", b"x" * 20, b"new")
    (root / "large.txt").write_bytes(b"new")
    undone = await undo.back_before({"p1"}, "p1")
    assert (undone.restored, set(undone.left)) == ((), {"linked.txt", "large.txt"})
    assert other.read_bytes() == b"new"
