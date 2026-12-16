"""A prompt may ask for a run that only reads: the answer to a teammate's question is found
without changing anything on the computer that answers."""

from pathlib import Path

import pytest

from plural.client.reconnect import CommandRejected
from plural.protocol.commands import PromptSubmit
from plural.protocol.events import ApprovalRequested, RunEnded, RunStarted, ToolEnded
from plural.protocol.models import PromptMode
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import running_session


async def test_a_read_only_prompt_reads_and_is_refused_a_write(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            use_tool("read", "c1", path="notes.txt"),
            use_tool("write", "c2", path="notes.txt", content="changed"),
            reply("They live in auth_sessions."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="where are refresh tokens?", read_only=True))

        read = await owner.next(ToolEnded)
        assert read.ok
        assert "alpha" in read.output
        refused = await owner.next(ToolEnded)
        assert not refused.ok
        assert "this run only reads" in refused.output
        await owner.next(RunEnded)
        # The host was never asked to let the write through: no approval could have allowed it.
        assert not any(isinstance(event, ApprovalRequested) for event in owner.events)
        assert (tmp_path / "ws" / "notes.txt").read_text() == "alpha\nbeta\n"


async def test_a_read_only_prompt_does_not_read_outside_the_folder(tmp_path: Path) -> None:
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    (outside / "notes.txt").write_text("sealed words")
    provider = FakeProvider(
        [use_tool("read", "c1", path=str(outside / "notes.txt")), reply("I cannot see it.")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="what is in there?", read_only=True))

        refused = await owner.next(ToolEnded)
        assert not refused.ok
        assert "outside the folder this question is about" in refused.output
        assert "sealed words" not in refused.output
        await owner.next(RunEnded)


async def test_a_read_only_prompt_does_not_join_a_run_that_is_going(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("write", "c1", path="a.txt", content="x"), reply("done")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="write a file"))
        await owner.next(RunStarted)
        await owner.next(ApprovalRequested)
        # Joined to this run, it would take the write away from it.
        with pytest.raises(CommandRejected, match="not running"):
            await owner.client.send(PromptSubmit(text="and what is in b?", read_only=True))


async def test_a_guest_whose_prompts_wait_for_the_host_cannot_send_a_read_only_one(
    tmp_path: Path,
) -> None:
    async with running_session(
        tmp_path,
        relayed=False,
        provider=FakeProvider([]),
        overrides={"prompt_mode": PromptMode.REVIEW},
    ) as session:
        await session.owner()
        guest = await session.guest("Aigerim")
        # Approved, a proposal runs as any other prompt: the limit would be lost on the way.
        with pytest.raises(CommandRejected, match="proposal"):
            await guest.client.send(PromptSubmit(text="look only", read_only=True))
