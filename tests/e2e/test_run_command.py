"""`plural run`: a task with nobody to ask."""

import asyncio
import gc
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from plural.agent.providers.base import LLMProvider
from plural.agent_setup import AgentStore, Choice
from plural.cli.run import Allow, Outcome, with_agent
from plural.cli.run import carry_out as run_task
from plural.client.reconnect import SessionClient
from plural.core.state import reduce
from plural.host.config import HostSettings
from plural.host.providers import ConfigError
from plural.protocol.commands import Command
from plural.protocol.models import PermissionMode, RunEndReason, SessionState
from plural.storage.sessions import session_path
from plural.storage.sqlite_store import SqliteEventStore
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import free_port


async def carry_out(
    settings: HostSettings, task: str, allow: Allow, *, provider: LLMProvider
) -> Outcome:
    outcome = Outcome()
    await run_task(settings, task, allow, outcome, provider=provider)
    return outcome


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


def started(tmp_path: Path, *arguments: str) -> "subprocess.Popen[str]":
    """`plural run` as a script starts it, on the demo agent."""
    (tmp_path / "ws").mkdir(exist_ok=True)
    return subprocess.Popen(
        [
            *(sys.executable, "-c", "from plural.cli.main import app; app()", "run"),
            *arguments,
        ],
        cwd=tmp_path / "ws",
        env={**os.environ, "PLURAL_DATA_DIR": str(tmp_path / "data"), "PLURAL_PROVIDER": "fake"},
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


@pytest.mark.skipif(sys.platform == "win32", reason="looks a process up by a signal")
async def test_the_command_a_cut_off_task_waits_for_is_stopped_before_it_returns(
    tmp_path: Path,
) -> None:
    left = tmp_path / "ws" / "pid"
    left.parent.mkdir()

    def pid() -> int:
        return int(left.read_text() or 0) if left.exists() else 0

    settings = HostSettings(
        workspace=left.parent, data_dir=tmp_path / "data", port=free_port(), provider="fake"
    )
    provider = FakeProvider([use_tool("bash", "c1", command="echo $$ > pid; exec sleep 60")])
    task = asyncio.create_task(carry_out(settings, "go", Allow.ALL, provider=provider))
    async with asyncio.timeout(20):
        while not pid():
            await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    with pytest.raises(ProcessLookupError):
        os.kill(pid(), 0)


async def test_a_task_cut_off_while_it_is_being_sent_leaves_no_error_unread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "ws").mkdir()
    settings = HostSettings(
        workspace=tmp_path / "ws", data_dir=tmp_path / "data", port=free_port(), provider="fake"
    )
    running: list[asyncio.Task[Outcome]] = []
    failed: list[str] = []

    async def cut_off(client: SessionClient, command: Command) -> None:
        # The connection closes under the command, whose answer nobody waits for any more.
        running[0].cancel()
        try:
            await sent(client, command)
        except Exception as error:
            failed.append(str(error))
            raise

    sent = SessionClient.send
    monkeypatch.setattr(SessionClient, "send", cut_off)
    unread: list[dict[str, object]] = []
    asyncio.get_running_loop().set_exception_handler(lambda _, context: unread.append(context))
    running.append(
        asyncio.create_task(carry_out(settings, "go", Allow.ALL, provider=FakeProvider([])))
    )
    # asyncio tells of an error nobody read once its future is collected. The traceback that the
    # task or `pytest.raises` keeps would hold it back.
    await asyncio.wait(running)
    assert running[0].cancelled()
    running.clear()
    gc.collect()
    assert failed == ["connection closed"]
    assert unread == []


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no such signals")
@pytest.mark.parametrize("number", [signal.SIGTERM, signal.SIGHUP, signal.SIGINT])
def test_a_signal_ends_the_agents_command_too(tmp_path: Path, number: signal.Signals) -> None:
    left = tmp_path / "ws" / "pid"
    run = started(tmp_path, "$ echo $$ > pid; exec sleep 60", "--allow", "all")
    try:
        deadline = time.monotonic() + 30
        while not (left.exists() and left.read_text().strip()):
            assert time.monotonic() < deadline
            assert run.poll() is None
            time.sleep(0.05)
        run.send_signal(number)
        run.communicate(timeout=20)
    finally:
        run.kill()
    assert run.returncode == 128 + number
    with pytest.raises(ProcessLookupError):
        os.kill(int(left.read_text()), 0)
    (session,) = (tmp_path / "data" / "sessions").glob("*.db")
    assert asyncio.run(mode_of(tmp_path / "data", session.stem)) is PermissionMode.DEFAULT


def test_every_failure_is_one_json_object(tmp_path: Path) -> None:
    def report(*arguments: str, given: str = "") -> tuple[int, dict[str, object]]:
        run = started(tmp_path, "--json", *arguments)
        out, err = run.communicate(given, timeout=30)
        assert "Traceback" not in err
        return run.returncode, json.loads(out)

    code, late = report("$ sleep 60", "--allow", "all", "--timeout", "0.05")
    assert (code, late["ok"], late["reason"]) == (124, False, "aborted")
    assert late["error"] == "gave up after 0.05 minutes"
    code, unknown = report("hi", "--room", "r_unknown")
    assert (code, unknown["reason"]) == (1, "error")
    assert "There is no session r_unknown" in str(unknown["error"])
    code, outside = report("hi", "--room", "../../x")
    assert (code, outside["error"]) == (1, "'../../x' is not a session id")
    assert not (tmp_path / "x.db").exists()
    code, long = report("-", given="x" * 32_001)
    assert code == 1
    assert "longer than 32000 characters" in str(long["error"])
    (tmp_path / "data" / "logs" / "run.log").unlink()
    (tmp_path / "data" / "logs" / "run.log").mkdir()
    code, unwritable = report("hi")
    assert (code, unwritable["ok"]) == (1, False)


async def test_what_the_rules_refuse_unasked_is_named_too(tmp_path: Path) -> None:
    (tmp_path / "ws").mkdir()
    provider = FakeProvider([use_tool("bash", "c1", command="rm -rf build"), reply("Refused.")])
    settings = HostSettings(
        workspace=tmp_path / "ws", data_dir=tmp_path / "data", port=free_port(), provider="fake"
    )
    outcome = await carry_out(settings, "clean", Allow.ALL, provider=provider)
    assert outcome.refused == ["bash rm -rf build"]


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
