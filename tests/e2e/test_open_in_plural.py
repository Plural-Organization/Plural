"""`open_in_plural`: the agent opens a part of the host's app, and only the host's (ADR 0064)."""

from pathlib import Path

from plural.protocol.commands import PromptSubmit, TrustedSet
from plural.protocol.events import AppAsked, ApprovalRequested, ToolEnded, TrustedChanged
from plural.protocol.models import AppPlace
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import running_session


async def test_it_opens_for_the_host_alone_and_asks_nobody(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            use_tool("open_in_plural", "c1", what="terminal"),
            use_tool("open_in_plural", "c2", what="file", target="notes.txt"),
            use_tool("open_in_plural", "c3", what="file", target="../secret"),
            use_tool("open_in_plural", "c4", what="review"),
            reply("Open."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(PromptSubmit(text="открой терминал и notes.txt"))
        asked = await owner.next(AppAsked)
        assert (asked.place, asked.target) == (AppPlace.TERMINAL, None)
        assert "window to open the terminal" in (await owner.next(ToolEnded)).output
        asked = await owner.next(AppAsked)
        assert (asked.place, asked.target) == (AppPlace.FILE, "notes.txt")
        assert (await owner.next(ToolEnded)).ok
        outside = await owner.next(ToolEnded)
        assert not outside.ok
        assert "outside the session's folder" in outside.output
        no_task = await owner.next(ToolEnded)
        assert not no_task.ok
        assert "not started for a channel's task" in no_task.output
        for _ in range(4):
            await guest.next(ToolEnded)
        assert not any(isinstance(event, AppAsked) for event in guest.events)
        assert not any(isinstance(event, ApprovalRequested) for event in owner.events)


async def test_a_guest_does_not_move_the_hosts_screen_not_even_a_trusted_one(
    tmp_path: Path,
) -> None:
    provider = FakeProvider(
        [
            use_tool("open_in_plural", "c1", what="invite"),
            use_tool("inbox_list", "c2"),
            reply("No."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        me = guest.client.projection.me
        assert me is not None
        await owner.client.send(TrustedSet(participant_id=me.id, enabled=True))
        await guest.next(TrustedChanged)
        await guest.client.send(PromptSubmit(text="open the invite menu"))
        for _ in range(2):
            ended = await owner.next(ToolEnded)
            assert not ended.ok
            assert "only a run the host started" in ended.output
        assert not any(isinstance(event, AppAsked | ApprovalRequested) for event in owner.events)
