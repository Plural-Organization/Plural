"""Files put back to before a prompt (ADR 0050), in a real session."""

from pathlib import Path

import pytest

from plural.client.connection import CommandRejected
from plural.protocol.commands import ApprovalRespond, FilesRestore, PromptSubmit
from plural.protocol.events import ApprovalRequested, FilesRestored, PromptAccepted, RunEnded
from plural.protocol.models import ApprovalDecision, ApprovalView, Delivery
from plural.storage.checkpoints import Checkpoints, drop_checkpoints
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import ROOM, Watcher, running_session


async def ask(owner: Watcher, text: str, delivery: Delivery = Delivery.STEER) -> str:
    await owner.client.send(PromptSubmit(text=text, delivery=delivery))
    return (await owner.next(PromptAccepted)).prompt_id


async def allow(owner: Watcher, asked: ApprovalView | None = None) -> None:
    approval = asked or (await owner.next(ApprovalRequested)).approval
    await owner.client.send(
        ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
    )


async def work(owner: Watcher, text: str, approvals: int) -> str:
    prompt = await ask(owner, text)
    for _ in range(approvals):
        await allow(owner)
    await owner.next(RunEnded)
    return prompt


async def back(owner: Watcher, prompt: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    await owner.client.send(FilesRestore(before_prompt_id=prompt))
    event = await owner.next(FilesRestored)
    return event.restored, event.left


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


async def test_a_message_sent_into_a_run_has_changes_of_its_own(tmp_path: Path) -> None:
    code = """
await edit(path="a.txt", old="one", new="two")
await write(path="b.txt", content="new")
"""
    provider = FakeProvider(
        [
            use_tool("write", "c1", path="a.txt", content="one\n"),
            use_tool("run_code", "c2", code=code),
            reply("Done."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        root = tmp_path / "ws"
        first = await ask(owner, "write it")
        waiting = (await owner.next(ApprovalRequested)).approval
        # A guest's message leaves the card open; the host's own would put it off.
        second = await ask(await session.guest("Alia"), "now change it")
        await allow(owner, waiting)
        await allow(owner)
        await allow(owner)
        await owner.next(RunEnded)
        assert (root / "a.txt").read_text() == "two\n"
        assert await back(owner, second) == (("a.txt", "b.txt"), ())
        assert (root / "a.txt").read_text() == "one\n"
        assert not (root / "b.txt").exists()
        assert await back(owner, first) == (("a.txt",), ())
        assert not (root / "a.txt").exists()


async def test_a_message_that_waited_goes_back_without_those_answered_before_it(
    tmp_path: Path,
) -> None:
    provider = FakeProvider(
        [
            use_tool("write", "c1", path="a.txt", content="a"),
            use_tool("write", "c2", path="b.txt", content="b"),
            reply("Done."),
            use_tool("write", "c3", path="c.txt", content="c"),
            reply("Done."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await ask(owner, "write a")
        waiting = (await owner.next(ApprovalRequested)).approval
        last = await ask(owner, "write c when you are done", Delivery.FOLLOW_UP)
        # A guest's message leaves the card open; the host's own would put it off.
        second = await ask(await session.guest("Alia"), "write b now")
        await allow(owner, waiting)
        await allow(owner)
        await allow(owner)
        await owner.next(RunEnded)
        assert await back(owner, last) == (("c.txt",), ())
        assert await back(owner, second) == (("b.txt",), ())
        assert (tmp_path / "ws" / "a.txt").exists()


async def test_a_store_that_cannot_be_read_still_gets_an_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    provider = FakeProvider([use_tool("write", "c1", path="a.txt", content="a"), reply("Done.")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        first = await work(owner, "write", 1)

        def broken(*_: object) -> None:
            raise RuntimeError("private detail")

        with monkeypatch.context() as patched:
            patched.setattr(Checkpoints, "back_before", broken)
            with pytest.raises(CommandRejected, match="the host could not do this"):
                await owner.client.send(FilesRestore(before_prompt_id=first))
        assert await back(owner, first) == (("a.txt",), ())


async def test_a_message_from_before_the_session_kept_versions_is_refused(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("write", "c1", path="a.txt", content="a"), reply("Done.")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        first = await work(await session.owner(), "write", 1)
    # As a branch, or a session of an older version, comes: its log, and nothing kept.
    drop_checkpoints(tmp_path / "data", ROOM)
    provider = FakeProvider([use_tool("write", "c2", path="b.txt", content="b"), reply("Done.")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        second = await work(owner, "write another", 1)
        with pytest.raises(CommandRejected, match="too far back"):
            await owner.client.send(FilesRestore(before_prompt_id=first))
        assert await back(owner, second) == (("b.txt",), ())
        assert (tmp_path / "ws" / "a.txt").exists()
