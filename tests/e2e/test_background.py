"""What the agent left running (ADR 0055): the room sees it, and its end wakes the agent."""

import asyncio
from pathlib import Path

import pytest

from plural.client.connection import CommandRejected
from plural.protocol.commands import ApprovalRespond, BackgroundStop, PromptSubmit, RunAbort
from plural.protocol.events import ApprovalRequested, BackgroundChanged, PromptAccepted, RunEnded
from plural.protocol.models import ApprovalDecision, RunEndReason
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import Watcher, running_session


async def yes(owner: Watcher) -> None:
    approval = (await owner.next(ApprovalRequested)).approval
    await owner.client.send(
        ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
    )


async def test_the_agent_is_woken_when_what_it_left_in_the_background_ends(tmp_path: Path) -> None:
    command = "sleep 0.6; echo built; exit 3"
    provider = FakeProvider(
        [
            use_tool(
                "bash", "c1", command=command, run_in_background=True, description="Build the app"
            ),
            reply("Building, I will tell you."),
            reply("The build failed with 3."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="build it"))
        await owner.next(PromptAccepted)
        await yes(owner)
        await owner.next(RunEnded)
        woken = await owner.next(PromptAccepted)
        assert (woken.via, woken.display) == ("job", "Build the app")
        assert 'exit="3"' in woken.text
        assert "built" in woken.text
        assert (await owner.next(RunEnded)).reason is RunEndReason.STOP


async def test_commands_that_start_one_another_do_not_go_on_for_good(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("plural.host.actor.JOBS_IN_A_ROW", 2)
    again = [
        turn
        for number in range(3)
        for turn in (
            use_tool("bash", f"c{number}", command=f"echo {number}", run_in_background=True),
            reply("Started the next one."),
        )
    ]
    provider = FakeProvider(again)
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="go"))
        for _ in range(3):
            await yes(owner)
            await owner.next(RunEnded)
        await asyncio.sleep(0.3)
        assert len(provider.requests) == 6
        assert "will not wake you" not in str(provider.requests[2].messages)
        assert "will not wake you" in str(provider.requests[4].messages)

        # What ended meanwhile is not lost: it is told after the next word of a person.
        provider.enqueue(reply("Hello."), reply("It printed 2."))
        await owner.client.send(PromptSubmit(text="hi"))
        await owner.next(RunEnded)
        await owner.next(RunEnded)
        assert "<ended" in str(provider.requests[7].messages[-1].content)


@pytest.mark.parametrize("ends", ["before the stop", "after the stop"])
async def test_work_a_person_stopped_is_not_started_again_by_its_own_command(
    tmp_path: Path, ends: str
) -> None:
    left = "sleep 0.2" if ends == "before the stop" else "sleep 0.8"
    provider = FakeProvider(
        [
            use_tool("bash", "c1", command=left, run_in_background=True),
            use_tool("bash", "c2", command="sleep 5"),
            reply("late"),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="go"))
        await owner.next(PromptAccepted)
        await yes(owner)
        await yes(owner)
        await asyncio.sleep(0.6)
        await owner.client.send(RunAbort())
        assert (await owner.next(RunEnded)).reason is RunEndReason.ABORTED
        await asyncio.sleep(0.4)
        assert owner.client.projection.state.run is None


async def test_the_room_sees_what_runs_on_and_the_host_stops_it(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            use_tool(
                "bash", "c1", command="sleep 30", run_in_background=True, description="Dev server"
            ),
            reply("It runs."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="start it"))
        await yes(owner)
        [running] = (await owner.next(BackgroundChanged)).commands
        assert (running.about, running.command) == ("Dev server", "sleep 30")
        await owner.next(RunEnded)
        guest = await session.guest("Alia")
        with pytest.raises(CommandRejected):
            await guest.client.send(BackgroundStop(id=running.id))
        await owner.client.send(BackgroundStop(id=running.id))
        assert (await owner.next(BackgroundChanged)).commands == ()
        # Stopped by the person: the agent is not woken to hear of it.
        await asyncio.sleep(0.2)
        assert len(provider.requests) == 2
