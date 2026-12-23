"""`plural run`: a task with nobody to ask."""

import asyncio
import json
import sys
from pathlib import Path

import pytest

from plural.agent.providers.base import LLMProvider
from plural.agent_setup import AgentStore, Choice
from plural.cli.run import Allow, Outcome, carry_out, with_agent
from plural.core.state import reduce
from plural.host.config import HostSettings
from plural.host.providers import ConfigError
from plural.protocol.models import PermissionMode, RunEndReason, SessionState
from plural.storage.sessions import session_path
from plural.storage.sqlite_store import SqliteEventStore
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import free_port


async def carried(tmp_path: Path, allow: Allow) -> Outcome:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    provider = FakeProvider([use_tool("write", "c1", path="a.txt", content="x\n"), reply("Done.")])
    settings = HostSettings(
        workspace=workspace, data_dir=tmp_path / "data", port=free_port(), provider="fake"
    )
    return await carry_out(settings, "write it", allow, provider=provider)


async def test_what_is_not_allowed_is_refused_and_named(tmp_path: Path) -> None:
    outcome = await carried(tmp_path, Allow.NOTHING)
    assert (outcome.text, outcome.code, outcome.refused) == ("Done.", 0, ["write a.txt"])
    assert not (tmp_path / "ws" / "a.txt").exists()


async def test_edits_are_made_when_allowed(tmp_path: Path) -> None:
    outcome = await carried(tmp_path, Allow.EDITS)
    assert outcome.refused == []
    assert (tmp_path / "ws" / "a.txt").read_text() == "x\n"
    assert json.loads(outcome.as_json())["result"] == "Done."


@pytest.mark.skipif(sys.platform != "darwin", reason="the sandbox is macOS's own")
async def test_commands_run_in_the_sandbox_and_ask_to_leave_it(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    provider = FakeProvider(
        [
            use_tool("bash", "c1", command="echo in > a.txt; echo out > ../b.txt"),
            use_tool("bash", "c2", command="echo out > ../b.txt", outside_sandbox=True),
            reply("Done."),
        ]
    )
    settings = HostSettings(
        workspace=workspace, data_dir=tmp_path / "data", port=free_port(), provider="fake"
    )
    outcome = await carry_out(settings, "go", Allow.SANDBOX, provider=provider)
    assert outcome.refused == ["bash echo out > ../b.txt"]
    assert (workspace / "a.txt").read_text() == "in\n"
    assert not (tmp_path / "b.txt").exists()
    told = str(provider.requests[1].messages[-1])
    assert "Operation not permitted" in told
    assert "outside_sandbox: true" in told


def test_a_run_that_failed_says_so() -> None:
    assert Outcome(reason=RunEndReason.LIMIT).code == 1


async def test_the_task_goes_on_when_what_it_left_in_the_background_ends(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    provider = FakeProvider(
        [
            use_tool("bash", "c1", command="sleep 2; echo 2 failed", timeout_s=1),
            reply("The tests run in the background."),
            use_tool("write", "c2", path="fix.txt", content="fixed\n"),
            reply("Both are fixed."),
        ]
    )
    settings = HostSettings(
        workspace=workspace, data_dir=tmp_path / "data", port=free_port(), provider="fake"
    )
    outcome = await carry_out(settings, "fix the tests", Allow.ALL, provider=provider)
    assert (outcome.text, outcome.code) == ("Both are fixed.", 0)
    assert (workspace / "fix.txt").exists()


async def mode_of(data: Path, room: str) -> PermissionMode:
    store = await SqliteEventStore.open(session_path(data, room))
    try:
        state = SessionState()
        for record in await store.read():
            state = reduce(state, record)
        return state.permission_mode
    finally:
        await store.close()


async def test_a_session_keeps_its_own_mode_however_the_task_ends(tmp_path: Path) -> None:
    (tmp_path / "ws").mkdir()

    async def go_on(room: str | None, allow: Allow, provider: LLMProvider) -> str:
        settings = HostSettings(
            workspace=tmp_path / "ws",
            data_dir=tmp_path / "data",
            port=free_port(),
            provider="fake",
            room=room,
        )
        return (await carry_out(settings, "go", allow, provider=provider)).room

    room = await go_on(None, Allow.ALL, FakeProvider([reply("Done.")]))
    assert await mode_of(tmp_path / "data", room) is PermissionMode.DEFAULT

    waiting = FakeProvider([use_tool("bash", "c1", command="sleep 30")])
    task = asyncio.create_task(go_on(room, Allow.ALL, waiting))
    async with asyncio.timeout(20):
        while not waiting.requests:
            await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await mode_of(tmp_path / "data", room) is PermissionMode.DEFAULT


def not_installed(*_: object, **__: object) -> None:
    return None


def test_a_task_runs_on_the_agent_of_this_computer_never_on_the_demo_by_itself(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "PLURAL_PROVIDER", "PLURAL_PRESET"):
        monkeypatch.delenv(name, raising=False)
    # No agent app is installed here, whatever this computer has.
    monkeypatch.setattr("plural.agent_setup.service.find", not_installed)
    settings = HostSettings(data_dir=tmp_path, workspace=tmp_path)
    with pytest.raises(ConfigError, match="no agent is set up"):
        with_agent(settings)
    named = HostSettings(data_dir=tmp_path, workspace=tmp_path, provider="fake")
    assert with_agent(named) is named

    store = AgentStore(tmp_path)
    store.set_key("anthropic", "sk-ant-saved")
    store.choose(Choice(preset="anthropic", model="claude-x"))
    found = with_agent(settings)
    assert (found.provider, found.model) == ("anthropic", "claude-x")
    assert found.api_key is not None
    assert found.api_key.get_secret_value() == "sk-ant-saved"

    monkeypatch.setenv("OPENAI_API_KEY", "in-the-environment")
    assert with_agent(settings) is settings
