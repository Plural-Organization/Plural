import asyncio
import os
import time
from pathlib import Path

from plural.protocol.commands import ApprovalRespond, ChatSend, PromptSubmit, RunAbort
from plural.protocol.events import ApprovalRequested, RunEnded
from plural.protocol.models import ApprovalDecision, RunEndReason
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import Watcher, running_session

# A login shell, a pipeline and a grandchild, like the command that hung a real host.
LONG = "echo $$ > {pidfile}; (sleep 60 | tail -1) & echo started; sleep 60 | tail -1; wait"


async def approve(owner: Watcher) -> None:
    approval = (await owner.next(ApprovalRequested)).approval
    await owner.client.send(
        ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
    )


def _written(pidfile: Path) -> bool:
    return pidfile.exists() and bool(pidfile.read_text().strip())


async def started_command(pidfile: Path) -> None:
    async with asyncio.timeout(5):
        while not await asyncio.to_thread(_written, pidfile):
            await asyncio.sleep(0.02)


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


async def test_abort_kills_the_running_command_within_seconds(tmp_path: Path) -> None:
    pidfile = tmp_path / "pid"
    provider = FakeProvider(
        [use_tool("bash", "c1", command=LONG.format(pidfile=pidfile)), reply("done")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="go"))
        await approve(owner)
        await started_command(pidfile)
        pid = int(await asyncio.to_thread(pidfile.read_text))
        assert alive(pid)

        started = time.monotonic()
        await owner.client.send(RunAbort())
        ended = await owner.next(RunEnded, timeout=3)

        assert time.monotonic() - started < 2
        assert ended.reason is RunEndReason.ABORTED
        await asyncio.sleep(0.2)
        assert not alive(pid)


async def test_commands_are_answered_while_a_command_runs(tmp_path: Path) -> None:
    pidfile = tmp_path / "pid"
    provider = FakeProvider(
        [use_tool("bash", "c1", command=LONG.format(pidfile=pidfile)), reply("done")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="go"))
        await approve(owner)
        await started_command(pidfile)

        async with asyncio.timeout(1):
            await owner.client.send(ChatSend(text="still there?"))
        await owner.client.send(RunAbort())
        await owner.next(RunEnded, timeout=3)
