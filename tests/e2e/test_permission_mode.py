import asyncio
from pathlib import Path

from plural.client.reconnect import JoinLink, SessionClient
from plural.core.policy.engine import PLAN_MODE
from plural.host.bootstrap import Host, build_host
from plural.host.config import HostSettings
from plural.protocol.commands import PermissionModeSet, PromptSubmit
from plural.protocol.events import (
    ApprovalRequested,
    PermissionModeChanged,
    RunEnded,
    SessionSnapshot,
    ToolEnded,
)
from plural.protocol.models import PermissionMode
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import CLIENT, Watcher, running_session
from tests.ports import free_port


def touch_provider() -> FakeProvider:
    return FakeProvider([use_tool("bash", "c1", command="touch made.txt"), reply("done")])


async def test_auto_mode_runs_commands_without_asking_the_host(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=touch_provider()) as session:
        owner = await session.owner()
        await owner.client.send(PermissionModeSet(mode=PermissionMode.AUTO))
        assert (await owner.next(PermissionModeChanged)).mode is PermissionMode.AUTO

        await owner.client.send(PromptSubmit(text="make the file"))
        assert (await owner.next(ToolEnded)).ok
        await owner.next(RunEnded)
        assert not any(isinstance(e, ApprovalRequested) for e in owner.events)


async def test_plan_mode_refuses_changes_and_tells_the_agent_why(tmp_path: Path) -> None:
    provider = touch_provider()
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PermissionModeSet(mode=PermissionMode.PLAN))
        await owner.next(PermissionModeChanged)

        await owner.client.send(PromptSubmit(text="make the file"))
        ended = await owner.next(ToolEnded)
        await owner.next(RunEnded)

        assert not ended.ok
        assert PLAN_MODE in ended.output
        assert not (tmp_path / "ws" / "made.txt").exists()
        assert "<plan_mode>" in str(provider.requests[0].messages[-1])
        assert not any(isinstance(e, ApprovalRequested) for e in owner.events)


async def test_a_session_continued_by_its_host_keeps_its_mode(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()

    def settings() -> HostSettings:
        return HostSettings(
            workspace=workspace,
            data_dir=tmp_path / "data",
            room="r_mode1",
            port=free_port(),
            provider="fake",
            approval_timeout_s=30,
        )

    first = await build_host(settings(), provider=FakeProvider([]))
    serving = asyncio.create_task(first.serve())
    owner = Watcher(SessionClient(JoinLink.parse(first.host_link), name="host", client=CLIENT))
    await owner.next(SessionSnapshot)
    await owner.client.send(PermissionModeSet(mode=PermissionMode.AUTO))
    await owner.next(PermissionModeChanged)
    await owner.stop()
    serving.cancel()
    await asyncio.gather(serving, return_exceptions=True)
    await first.close()

    second = await build_host(settings(), provider=touch_provider())
    serving = asyncio.create_task(second.serve())
    again = Watcher(SessionClient(JoinLink.parse(second.host_link), name="host", client=CLIENT))
    try:
        await again.next(SessionSnapshot)
        assert again.client.projection.state.permission_mode is PermissionMode.AUTO
        # The gate follows it too: the command runs without asking the host.
        await again.client.send(PromptSubmit(text="make the file"))
        assert (await again.next(ToolEnded)).ok
        await again.next(RunEnded)
        assert not any(isinstance(e, ApprovalRequested) for e in again.events)
    finally:
        await again.stop()
        serving.cancel()
        await asyncio.gather(serving, return_exceptions=True)
        await second.close()


async def test_danger_is_not_kept_when_the_host_starts_again(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()

    async def opened() -> tuple[Watcher, asyncio.Task[None], Host]:
        settings = HostSettings(
            workspace=workspace, data_dir=tmp_path / "data", room="r_mode2", port=free_port()
        )
        host = await build_host(settings, provider=FakeProvider([]))
        serving = asyncio.create_task(host.serve())
        link = JoinLink.parse(host.host_link)
        watcher = Watcher(SessionClient(link, name="host", client=CLIENT))
        await watcher.next(SessionSnapshot)
        return watcher, serving, host

    async def closed(watcher: Watcher, serving: asyncio.Task[None], host: Host) -> None:
        await watcher.stop()
        serving.cancel()
        await asyncio.gather(serving, return_exceptions=True)
        await host.close()

    first = await opened()
    await first[0].client.send(PermissionModeSet(mode=PermissionMode.DANGER))
    assert (await first[0].next(PermissionModeChanged)).mode is PermissionMode.DANGER
    await closed(*first)

    again = await opened()
    try:
        assert again[0].client.projection.state.permission_mode is PermissionMode.DEFAULT
    finally:
        await closed(*again)
