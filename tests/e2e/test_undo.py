"""Files put back to before a prompt (ADR 0050), in a real session."""

from pathlib import Path

import pytest

from plural.client.connection import CommandRejected
from plural.protocol.commands import ApprovalRespond, FilesRestore, PromptSubmit
from plural.protocol.events import ApprovalRequested, FilesRestored, PromptAccepted, RunEnded
from plural.protocol.models import ApprovalDecision
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import Watcher, running_session


async def work(owner: Watcher, text: str, approvals: int) -> str:
    await owner.client.send(PromptSubmit(text=text))
    prompt = (await owner.next(PromptAccepted)).prompt_id
    for _ in range(approvals):
        approval = (await owner.next(ApprovalRequested)).approval
        await owner.client.send(
            ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
        )
    await owner.next(RunEnded)
    return prompt


async def test_files_go_back_and_what_others_changed_stays(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            use_tool("write", "c1", path="a.txt", content="one\n"),
            use_tool("write", "c2", path="b.txt", content="mine\n"),
            reply("Wrote both."),
            use_tool("edit", "c3", path="a.txt", old="one", new="two"),
            use_tool("write", "c4", path="new/c.txt", content="new\n"),
            reply("Changed."),
            reply("I see."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        root = tmp_path / "ws"
        await work(owner, "write", 2)
        second = await work(owner, "change", 2)
        assert (root / "a.txt").read_text() == "two\n"

        with pytest.raises(CommandRejected):
            await guest.client.send(FilesRestore(before_prompt_id=second))
        await owner.client.send(FilesRestore(before_prompt_id=second))
        event = await owner.next(FilesRestored)
        assert (event.restored, event.left) == (("a.txt", "new/c.txt"), ())
        assert (root / "a.txt").read_text() == "one\n"
        assert not (root / "new" / "c.txt").exists()
        assert (root / "b.txt").read_text() == "mine\n"
        with pytest.raises(CommandRejected):
            await owner.client.send(FilesRestore(before_prompt_id=second))

        # The agent hears that its work is gone, before the next prompt.
        await work(owner, "go on", 0)
        assert "The host put these files back" in str(provider.requests[-1].messages)


async def test_a_file_someone_changed_since_is_left_alone(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            use_tool("write", "c1", path="a.txt", content="one\n"),
            use_tool("write", "c2", path="b.txt", content="one\n"),
            reply("Done."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        root = tmp_path / "ws"
        first = await work(owner, "write", 2)
        (root / "a.txt").write_text("a teammate's\n")
        await owner.client.send(FilesRestore(before_prompt_id=first))
        event = await owner.next(FilesRestored)
        assert (event.restored, event.left) == (("b.txt",), ("a.txt",))
        assert (root / "a.txt").read_text() == "a teammate's\n"
        assert not (root / "b.txt").exists()
