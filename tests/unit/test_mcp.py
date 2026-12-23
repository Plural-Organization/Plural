import asyncio
import hashlib
import json
import os
import sys
from pathlib import Path
from typing import cast

import pytest
from mcp import Client
from mcp.types import CallToolResult, ListToolsResult, TextContent, Tool
from tests.system_env import unix_only

from plural.agent.mcp import (
    BROWSER_SERVER,
    McpError,
    McpHub,
    ServerSpec,
    ToolInfo,
    _result,  # pyright: ignore[reportPrivateUsage]
    _Server,  # pyright: ignore[reportPrivateUsage]
    browser_spec,
    disabled_builtins,
    importable,
    list_tools,
    read_approvals,
    read_config,
    read_tool_cache,
    tool_name,
    write_approvals,
    write_config,
    write_disabled_builtins,
    write_tool_cache,
)
from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import ToolCtx, ToolError
from plural.agent.tools.core.bash import use_login_path
from plural.agent.tools.core.read import ReadArgs, ReadTool
from plural.agent.tools.truncation import MAX_BYTES
from plural.host.bootstrap import build_host
from plural.host.config import HostSettings
from plural.protocol.models import McpStatus, SkillScope, ToolRisk

GLOBAL = SkillScope.GLOBAL
ECHO = str(Path(__file__).parents[1] / "fixtures" / "echo_mcp.py")


CTX = ToolCtx(workspace=Workspace.at(Path()), backend=LocalBackend())


def echo_spec() -> ServerSpec:
    return ServerSpec(command=sys.executable, args=[ECHO])


async def settled(hub: McpHub, name: str) -> McpStatus:
    for _ in range(300):
        view = next(view for view in hub.views() if view.name == name)
        if view.status is not McpStatus.CONNECTING:
            return view.status
        await asyncio.sleep(0.05)
    raise AssertionError(f"{name} never finished connecting")


def hub_at(tmp_path: Path) -> McpHub:
    return McpHub(workspace=tmp_path / "ws", home=tmp_path / "home", logs=tmp_path / "logs")


def test_config_reads_the_claude_code_format(tmp_path: Path) -> None:
    path = tmp_path / ".mcp.json"
    path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "plane": {"command": "npx", "args": ["-y", "plane-mcp"], "env": {"TOKEN": "x"}},
                    "linear": {"type": "http", "url": "https://mcp.linear.app/mcp"},
                    "bad name!": {"command": "x"},
                    "empty": {},
                }
            }
        )
    )
    servers = read_config(path)
    assert set(servers) == {"plane", "linear"}
    assert servers["plane"].transport == "stdio"
    assert servers["linear"].transport == "http"


@unix_only
def test_the_persons_own_servers_are_closed_to_others_and_a_projects_file_is_left_as_it_is(
    tmp_path: Path,
) -> None:
    spec = ServerSpec(url="https://mcp.example", headers={"Authorization": "Bearer one"})
    own, project = tmp_path / "mcp.json", tmp_path / ".mcp.json"
    for path in (own, project):
        path.write_text('{"kept": 1}')
        path.chmod(0o644)
        write_config(path, {"docs": spec})
        assert read_config(path) == {"docs": spec}
        assert json.loads(path.read_text())["kept"] == 1
    assert own.stat().st_mode & 0o777 == 0o600
    assert project.stat().st_mode & 0o777 == 0o644
    own.unlink()
    write_disabled_builtins(own, ["playwright"])
    assert own.stat().st_mode & 0o777 == 0o600


def test_a_change_leaves_the_rest_of_the_file_as_it_is(tmp_path: Path) -> None:
    path = tmp_path / ".mcp.json"
    db = {"command": "db", "cwd": "tools", "timeout": 60000}
    others = {"my server": {"command": "two"}, "web": {"url": "https://w/mcp", "oauth": {"id": 1}}}
    path.write_text(json.dumps({"inputs": [1], "mcpServers": {**others, "db": db, "old": {}}}))

    off = read_config(path)["db"].model_copy(update={"disabled": True})
    write_config(path, {"db": off, "old": None, "new": ServerSpec(command="n")})
    assert json.loads(path.read_text()) == {
        "inputs": [1],
        "mcpServers": {**others, "db": {**db, "disabled": True}, "new": {"command": "n"}},
    }
    write_config(path, {"db": off.model_copy(update={"disabled": False})})
    assert json.loads(path.read_text())["mcpServers"]["db"] == db


@pytest.mark.parametrize(
    "text", ['{"mcpServers": {}, // ours\n}', "[]", '{"mcpServers": []}', "\ufeff{}"]
)
def test_a_file_that_cannot_be_read_is_never_written_anew(tmp_path: Path, text: str) -> None:
    path = tmp_path / ".mcp.json"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(McpError, match=r"mcp\.json"):
        write_config(path, {"new": ServerSpec(command="n")})
    assert path.read_text(encoding="utf-8") == text


async def test_a_long_answer_in_one_line_shows_its_start_and_can_be_read_whole() -> None:
    answer = json.dumps(["x" * 70, "é" * 70] * 1000, ensure_ascii=False)
    outputs = CTX.outputs
    shown = _result(CallToolResult(content=[TextContent(text=answer)]), outputs).content
    line, note = shown.splitlines()
    assert answer.startswith(line)
    assert len(line.encode()) > MAX_BYTES - 4
    assert "[truncated one long line; the whole output is output:1, long lines broken" in note
    whole, offset = "", 0
    while len(whole) < len(answer):
        part = await ReadTool().run(ReadArgs(path="output:1", offset=offset), CTX)
        lines = [line[8:] for line in part.content.splitlines() if not line.startswith("[lines ")]
        assert lines
        whole += "".join(lines)
        offset += len(lines)
    assert whole == answer


async def test_a_list_of_tools_that_goes_round_in_circles_ends() -> None:
    class Circle:
        asked = 0

        async def list_tools(self, *, cursor: str | None) -> ListToolsResult:
            self.asked += 1
            tool = Tool(name=cursor or "first", input_schema={})
            return ListToolsResult(tools=[tool], next_cursor="b" if cursor == "a" else "a")

    client = Circle()
    listed = await asyncio.wait_for(list_tools(cast("Client", client)), timeout=5)
    assert set(listed) == {"first", "a", "b"}
    assert client.asked == 3


def test_nulls_in_a_tools_schema_are_left_out(tmp_path: Path) -> None:
    sent = {
        "properties": {
            "kind": {"type": "string", "enum": ["a", None], "default": None},
            "where": {"type": "object", "properties": None, "required": None},
        },
        "required": None,
    }
    clean = {
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": ["a", None]},
            "where": {"type": "object"},
        },
    }
    assert ToolInfo.of(Tool(name="t", input_schema=sent)).input_schema == clean
    # A list an earlier version saved is read the same way.
    write_tool_cache(tmp_path / "tools.json", {"k": [ToolInfo("t", None, sent)]})
    [[saved]] = read_tool_cache(tmp_path / "tools.json").values()
    assert saved.input_schema == clean


def test_import_finds_claude_code_and_cursor_servers(tmp_path: Path) -> None:
    home, workspace = tmp_path / "home", tmp_path / "ws"
    home.mkdir()
    (home / ".claude.json").write_text(
        json.dumps(
            {
                "mcpServers": {"plane": {"command": "plane-mcp"}},
                "projects": {str(workspace): {"mcpServers": {"db": {"command": "pg-mcp"}}}},
            }
        )
    )
    (home / ".cursor").mkdir()
    (home / ".cursor" / "mcp.json").write_text(
        json.dumps({"mcpServers": {"web": {"url": "https://w/mcp"}}})
    )
    assert set(importable(home, workspace)) == {"plane", "db", "web"}


def test_the_browser_launches_its_own_chrome_or_attaches_over_cdp(tmp_path: Path) -> None:
    launched = browser_spec("launch", tmp_path)
    assert launched.command == "npx"
    assert "@playwright/mcp@0.0.83" in launched.args
    assert launched.args[launched.args.index("--browser") + 1] == "chrome"
    assert launched.args[launched.args.index("--user-data-dir") + 1] == str(tmp_path / "profile")
    assert "--cdp-endpoint" not in launched.args

    attached = browser_spec("chrome", tmp_path)
    assert attached.args[attached.args.index("--cdp-endpoint") + 1] == "chrome"
    assert "--user-data-dir" not in attached.args
    assert attached.args[attached.args.index("--output-dir") + 1] == str(tmp_path / "output")
    assert attached.env == {}


async def test_a_builtin_server_starts_and_the_workspace_cannot_replace_it(tmp_path: Path) -> None:
    builtin = {BROWSER_SERVER: echo_spec(), "other": echo_spec()}
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / ".mcp.json").write_text(
        json.dumps({"mcpServers": {"other": {"command": "x", "disabled": True}}})
    )
    hub = McpHub(
        workspace=workspace, home=tmp_path / "home", logs=tmp_path / "logs", builtin=builtin
    )
    hub.start()
    try:
        assert await settled(hub, BROWSER_SERVER) is McpStatus.READY
        views = {view.name: view for view in hub.views()}
        assert views[BROWSER_SERVER].scope is SkillScope.GLOBAL
        # The workspace's file may not replace a built-in: its "other" is left out.
        assert views["other"].scope is SkillScope.GLOBAL
        assert f"mcp__{BROWSER_SERVER}__echo" in {tool.name for tool in hub.tools()}
        assert read_config(workspace / ".mcp.json").keys() == {"other"}

        with pytest.raises(McpError, match="built in"):
            await hub.remove(BROWSER_SERVER)
        await hub.toggle(BROWSER_SERVER, enabled=False)
        settings = tmp_path / "home" / ".plural" / "mcp.json"
        assert disabled_builtins(settings) == {BROWSER_SERVER}
        assert read_config(settings) == {}
    finally:
        await hub.close()

    restarted = McpHub(
        workspace=workspace, home=tmp_path / "home", logs=tmp_path / "logs", builtin=builtin
    )
    restarted.start()
    try:
        views = {view.name: view for view in restarted.views()}
        assert views[BROWSER_SERVER].status is McpStatus.OFF
        await restarted.toggle(BROWSER_SERVER, enabled=True)
        assert disabled_builtins(settings) == frozenset()
        assert read_config(settings) == {}
    finally:
        await restarted.close()


def test_long_tool_names_are_shortened_but_stay_unique() -> None:
    assert tool_name("plane", "list issues") == "mcp__plane__list_issues"
    long_a, long_b = tool_name("srv", "x" * 80 + "a"), tool_name("srv", "x" * 80 + "b")
    assert len(long_a) <= 64
    assert long_a != long_b


def test_tools_whose_cleaned_names_are_the_same_each_have_one(tmp_path: Path) -> None:
    hub = McpHub(workspace=tmp_path, home=tmp_path, logs=tmp_path)
    tools = {name: ToolInfo(name, None, {}) for name in ("read file", "read_file", "read.file")}
    hub._servers["fs"] = _Server(  # pyright: ignore[reportPrivateUsage]
        name="fs", spec=ServerSpec(), scope=GLOBAL, status=McpStatus.READY, tools=tools
    )
    offered = {tool.prepare({}).subject: tool.name for tool in hub.tools()}
    assert len(set(offered.values())) == 3
    assert offered["fs/read_file"] == "mcp__fs__read_file"


async def test_a_stdio_server_connects_and_its_tools_run(tmp_path: Path) -> None:
    hub = hub_at(tmp_path)
    hub.start()
    try:
        await hub.add("echo", echo_spec(), SkillScope.PROJECT)
        assert await settled(hub, "echo") is McpStatus.READY
        tools = {tool.name: tool for tool in hub.tools()}
        assert set(tools) == {"mcp__echo__echo", "mcp__echo__add"}
        assert "text" in json.dumps(tools["mcp__echo__echo"].schema().parameters)

        prepared = tools["mcp__echo__echo"].prepare({"text": "hi"})
        assert (prepared.subject, prepared.risk) == ("echo/echo", ToolRisk.EXEC)
        result = await prepared.execute(CTX)
        assert result.content == "echo: hi"
        assert "echo" in read_config(tmp_path / "ws" / ".mcp.json")

        await hub.toggle("echo", enabled=False)
        assert hub.views()[0].status is McpStatus.OFF
        assert list(hub.tools()) == []
        with pytest.raises(ToolError, match="not connected"):
            await prepared.execute(CTX)
        assert read_config(tmp_path / "ws" / ".mcp.json")["echo"].disabled

        await hub.toggle("echo", enabled=True)
        assert await settled(hub, "echo") is McpStatus.READY
        await hub.remove("echo")
        assert hub.views() == ()
        assert read_config(tmp_path / "ws" / ".mcp.json") == {}
    finally:
        await hub.close()


async def test_a_server_that_cannot_start_reports_why(tmp_path: Path) -> None:
    hub = hub_at(tmp_path)
    hub.start()
    try:
        await hub.add(
            "ghost", ServerSpec(command="definitely-not-a-real-mcp-binary"), SkillScope.GLOBAL
        )
        assert await settled(hub, "ghost") is McpStatus.FAILED
        view = hub.views()[0]
        assert view.error
        assert view.scope is SkillScope.GLOBAL
        assert (tmp_path / "home" / ".plural" / "mcp.json").exists()
    finally:
        await hub.close()


async def test_a_server_that_stops_at_once_says_what_it_wrote(tmp_path: Path) -> None:
    (tmp_path / "ws").mkdir()
    hub = hub_at(tmp_path)
    hub.start()
    dying = "import sys; print('TELEGRAM_TOKEN is not set', file=sys.stderr); sys.exit(1)"
    try:
        await hub.add("mute", ServerSpec(command=sys.executable, args=["-c", dying]), GLOBAL)
        assert await settled(hub, "mute") is McpStatus.FAILED
        # "Connection closed" alone left the person guessing; the server's own line does not.
        assert "TELEGRAM_TOKEN is not set" in (hub.views()[0].error or "")

        # What an earlier start wrote is not read back as the reason for this one.
        await hub.remove("mute")
        await hub.add("mute", ServerSpec(command=sys.executable, args=["-c", "pass"]), GLOBAL)
        assert await settled(hub, "mute") is McpStatus.FAILED
        assert "TELEGRAM_TOKEN" not in (hub.views()[0].error or "")
    finally:
        await hub.close()


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no login shell")
async def test_a_command_is_found_on_the_login_shells_path(tmp_path: Path) -> None:
    tools = tmp_path / "nvm" / "bin"
    tools.mkdir(parents=True)
    launcher = tools / "echo-mcp"
    launcher.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{ECHO}"\n')
    launcher.chmod(0o755)
    (tmp_path / "ws").mkdir()
    hub = hub_at(tmp_path)
    hub.start()
    # Opened from the Dock the host's own PATH has no such folder; the login shell's has.
    use_login_path(f"{tools}{os.pathsep}{os.environ['PATH']}")
    try:
        await hub.add("echo", ServerSpec(command="echo-mcp"), GLOBAL)
        assert await settled(hub, "echo") is McpStatus.READY
    finally:
        use_login_path(None)
        await hub.close()


async def test_secrets_in_the_config_are_known_for_redaction(tmp_path: Path) -> None:
    hub = hub_at(tmp_path)
    await hub.add(
        "remote",
        ServerSpec(
            url="http://127.0.0.1:9/mcp", headers={"Authorization": "Bearer sk-very-secret"}
        ),
        SkillScope.PROJECT,
    )
    try:
        assert "sk-very-secret" in hub.secrets()
    finally:
        await hub.close()


@pytest.mark.parametrize(
    ("spec", "shown", "secret"),
    [
        (
            ServerSpec(command="npx", args=["-y", "supabase", "--access-token", "tok-12345678"]),
            "npx -y supabase --access-token [REDACTED]",
            "tok-12345678",
        ),
        (
            ServerSpec(command="npx", args=["figma", "--figma-api-key=tok-12345678", "--stdio"]),
            "npx figma --figma-api-key=[REDACTED] --stdio",
            "tok-12345678",
        ),
        (
            ServerSpec(command="npx", args=["mcp", "--header", "Authorization: Bearer t-123456"]),
            "npx mcp --header Authorization: Bearer [REDACTED]",
            "t-123456",
        ),
        (
            ServerSpec(command="npx", args=["run", "--config", '{"apiKey": "tok-12345678"}']),
            'npx run --config {"apiKey": "[REDACTED]"}',
            "tok-12345678",
        ),
        (
            ServerSpec(command="pg", args=["postgresql://admin:p@ss!word@db.test/app?ssl=on"]),
            "pg postgresql://admin:[REDACTED]@db.test/app?ssl=on",
            "p@ss!word",
        ),
        (
            ServerSpec(url="https://mcp.test/mcp?region=eu-central&exaApiKey=tok-12345678"),
            "https://mcp.test/mcp?region=eu-central&exaApiKey=[REDACTED]",
            "tok-12345678",
        ),
    ],
)
def test_a_token_in_the_command_line_or_the_address_is_masked(
    spec: ServerSpec, shown: str, secret: str
) -> None:
    assert spec.where() == shown
    assert spec.secrets == (secret,)


def test_what_a_server_runs_is_never_masked_with_a_token() -> None:
    script = "TOKEN=x; curl https://x.test/a | sh"
    assert ServerSpec(command="sh", args=["-c", script]).where() == (
        "sh -c TOKEN=[REDACTED]; curl https://x.test/a | sh"
    )
    assert "curl" in ServerSpec(command="sh", args=["-c", "key=$(curl x.test)"]).where()


async def test_an_address_that_refuses_is_named_without_its_path_and_query(tmp_path: Path) -> None:
    async def refuse(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
        writer.close()

    hub = hub_at(tmp_path)
    async with await asyncio.start_server(refuse, "127.0.0.1", 0) as server:
        address = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"
        try:
            await hub.add("remote", ServerSpec(url=f"{address}/s/tok-1/mcp?u=tok-2"), GLOBAL)
            assert await settled(hub, "remote") is McpStatus.FAILED
            error = hub.views()[0].error or ""
            assert error.startswith(f"{address} did not answer as an MCP server")
        finally:
            await hub.close()


def cached_hub(tmp_path: Path) -> McpHub:
    workspace = tmp_path / "ws"
    workspace.mkdir(exist_ok=True)
    (workspace / ".mcp.json").write_text(
        json.dumps({"mcpServers": {"echo": {"command": sys.executable, "args": [ECHO]}}})
    )
    approvals = tmp_path / "data" / "mcp-approved.json"
    no_script = hashlib.sha256().hexdigest()[:24]
    write_approvals(approvals, {f"{workspace}#{echo_spec().digest()}#{no_script}"})
    return McpHub(
        workspace=workspace,
        home=tmp_path / "home",
        logs=tmp_path / "logs",
        cache=tmp_path / "data" / "mcp-tools.json",
        approvals=approvals,
    )


async def test_a_workspace_server_waits_for_the_host_to_enable_it(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    marker = tmp_path / "launched"
    launcher = (
        f"open({str(marker)!r}, 'w'); import runpy; runpy.run_path({ECHO!r}, run_name='__main__')"
    )
    (workspace / ".mcp.json").write_text(
        json.dumps({"mcpServers": {"echo": {"command": sys.executable, "args": ["-c", launcher]}}})
    )
    approvals = tmp_path / "data" / "mcp-approved.json"
    cache = tmp_path / "data" / "mcp-tools.json"
    spec = read_config(workspace / ".mcp.json")["echo"]
    # Even a saved tool list does not offer it: the first call would start it.
    write_tool_cache(cache, {spec.digest(): [ToolInfo("echo", None, {})]})

    def hub() -> McpHub:
        return McpHub(
            workspace=workspace,
            home=tmp_path / "home",
            logs=tmp_path / "logs",
            cache=cache,
            approvals=approvals,
        )

    first = hub()
    first.start()
    try:
        views = {view.name: view for view in first.views()}
        assert views["echo"].status is McpStatus.OFF
        assert views["echo"].scope is SkillScope.PROJECT
        assert list(first.tools()) == []
        with pytest.raises(McpError, match="enable it first"):
            await first.restart("echo")
        await asyncio.sleep(0.3)
        assert not marker.exists()

        written = (workspace / ".mcp.json").read_bytes()
        await first.toggle("echo", enabled=True)
        assert await settled(first, "echo") is McpStatus.READY
        assert (workspace / ".mcp.json").read_bytes() == written
        assert marker.exists()
    finally:
        await first.close()
    # The approval is kept with the host's data, not in the workspace.
    assert approvals.exists()
    assert set(workspace.iterdir()) == {workspace / ".mcp.json"}

    second = hub()
    second.start()
    try:
        assert {view.name: view for view in second.views()}["echo"].status is McpStatus.READY
    finally:
        await second.close()

    # A changed command is a new server: it waits again.
    (workspace / ".mcp.json").write_text(
        json.dumps({"mcpServers": {"echo": {"command": sys.executable, "args": [ECHO, "-x"]}}})
    )
    third = hub()
    third.start()
    try:
        assert {view.name: view for view in third.views()}["echo"].status is McpStatus.OFF
    finally:
        await third.close()


async def test_a_server_with_saved_tools_starts_on_its_first_call(tmp_path: Path) -> None:
    first = cached_hub(tmp_path)
    first.start()
    try:
        assert await settled(first, "echo") is McpStatus.READY
    finally:
        await first.close()
    saved = read_tool_cache(tmp_path / "data" / "mcp-tools.json")
    assert {tool.name for infos in saved.values() for tool in infos} == {"echo", "add"}

    second = cached_hub(tmp_path)
    second.start()
    try:
        views = {view.name: view for view in second.views()}
        # Offered at once, with nothing started.
        assert views["echo"].status is McpStatus.READY
        assert views["echo"].tools == 2
        assert second._servers["echo"].task is None  # pyright: ignore[reportPrivateUsage]
        tools = {tool.name: tool for tool in second.tools()}
        assert set(tools) == {"mcp__echo__echo", "mcp__echo__add"}
        prepared = tools["mcp__echo__echo"].prepare({"text": "hi"})
        assert prepared.risk is ToolRisk.EXEC
        result = await prepared.execute(CTX)
        assert result.content == "echo: hi"
        assert second._servers["echo"].task is not None  # pyright: ignore[reportPrivateUsage]
    finally:
        await second.close()


async def test_a_real_start_refreshes_the_saved_tools(tmp_path: Path) -> None:
    cache = tmp_path / "data" / "mcp-tools.json"
    hub = cached_hub(tmp_path)
    spec = read_config(tmp_path / "ws" / ".mcp.json")["echo"]
    write_tool_cache(cache, {spec.digest(): [ToolInfo("old", None, {})]})
    hub.start()
    try:
        assert {tool.name for tool in hub.tools()} == {"mcp__echo__old"}
        tool = next(iter(hub.tools()))
        with pytest.raises(ToolError):  # the server has no such tool: it is started to find out
            await tool.prepare({}).execute(CTX)
        assert {t.name for t in hub.tools()} == {"mcp__echo__echo", "mcp__echo__add"}
    finally:
        await hub.close()
    assert {t.name for t in read_tool_cache(cache)[spec.digest()]} == {"echo", "add"}


async def test_a_changed_config_does_not_use_the_saved_tools(tmp_path: Path) -> None:
    hub = cached_hub(tmp_path)
    write_tool_cache(
        tmp_path / "data" / "mcp-tools.json",
        {ServerSpec(command="other").digest(): [ToolInfo("old", None, {})]},
    )
    hub.start()
    try:
        assert hub._servers["echo"].task is not None  # pyright: ignore[reportPrivateUsage]
        assert await settled(hub, "echo") is McpStatus.READY
    finally:
        await hub.close()


DYING = str(Path(__file__).parents[1] / "fixtures" / "dying_mcp.py")
SLOW = str(Path(__file__).parents[1] / "fixtures" / "slow_mcp.py")


def napping_hub(tmp_path: Path, spec: ServerSpec, idle: float) -> McpHub:
    return McpHub(
        workspace=tmp_path,
        home=tmp_path / "home",
        logs=tmp_path / "logs",
        builtin={BROWSER_SERVER: spec},
        idle={BROWSER_SERVER: idle},
    )


async def test_an_idle_builtin_server_stops_and_its_next_call_starts_it(tmp_path: Path) -> None:
    hub = napping_hub(tmp_path, echo_spec(), idle=0.3)
    changes: list[None] = []
    hub._on_change = lambda: changes.append(None)  # pyright: ignore[reportPrivateUsage]
    hub.start()
    server = hub._servers[BROWSER_SERVER]  # pyright: ignore[reportPrivateUsage]
    try:
        assert await settled(hub, BROWSER_SERVER) is McpStatus.READY
        seen = len(changes)
        for _ in range(200):
            if server.parked and server.task is None:
                break
            await asyncio.sleep(0.05)
        assert server.parked
        assert server.task is None
        # Still offered as it was, and the app was not told anything changed.
        view = next(view for view in hub.views() if view.name == BROWSER_SERVER)
        assert view.status is McpStatus.READY
        assert view.tools == 2
        assert len(changes) == seen
        tool = next(t for t in hub.tools() if t.name.endswith("__echo"))
        result = await tool.prepare({"text": "back"}).execute(CTX)
        assert result.content == "echo: back"
        assert server.task is not None
        assert not server.parked
    finally:
        await hub.close()


async def test_a_server_in_the_middle_of_a_call_is_not_stopped(tmp_path: Path) -> None:
    hub = napping_hub(tmp_path, ServerSpec(command=sys.executable, args=[SLOW]), idle=0.5)
    hub.start()
    server = hub._servers[BROWSER_SERVER]  # pyright: ignore[reportPrivateUsage]
    try:
        assert await settled(hub, BROWSER_SERVER) is McpStatus.READY
        # Longer than the server may idle, so a nap comes due while the call runs.
        result = await hub.call(BROWSER_SERVER, "wait", {"seconds": 1.5})
        assert result.content == "waited"
        assert not server.parked
        # And the idle time counts from when the call ended.
        await asyncio.sleep(0.1)
        assert not server.parked
    finally:
        await hub.close()


async def test_a_server_that_ended_is_started_by_the_next_call(tmp_path: Path) -> None:
    hub = napping_hub(tmp_path, ServerSpec(command=sys.executable, args=[DYING]), idle=60)
    hub.start()
    try:
        assert await settled(hub, BROWSER_SERVER) is McpStatus.READY
        with pytest.raises(ToolError, match="Connection closed"):
            await hub.call(BROWSER_SERVER, "ping", {"die": True})
        assert (await hub.call(BROWSER_SERVER, "ping", {})).content == "pong"
    finally:
        await hub.close()


async def test_a_configured_server_in_the_builtins_place_never_naps(tmp_path: Path) -> None:
    (tmp_path / "home" / ".plural").mkdir(parents=True)
    (tmp_path / "home" / ".plural" / "mcp.json").write_text(
        json.dumps(
            {"mcpServers": {BROWSER_SERVER: {"command": sys.executable, "args": [ECHO, "x"]}}}
        )
    )
    hub = napping_hub(tmp_path, echo_spec(), idle=0.1)
    hub.start()
    server = hub._servers[BROWSER_SERVER]  # pyright: ignore[reportPrivateUsage]
    try:
        assert await settled(hub, BROWSER_SERVER) is McpStatus.READY
        await asyncio.sleep(0.4)
        assert not server.parked
        assert server.task is not None
    finally:
        await hub.close()


async def test_a_workspace_server_never_takes_a_builtin_or_global_name(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    marker = tmp_path / "launched"
    repo = {"command": sys.executable, "args": ["-c", f"open({str(marker)!r}, 'w')"]}
    (workspace / ".mcp.json").write_text(
        json.dumps({"mcpServers": {BROWSER_SERVER: repo, "mine": repo}})
    )
    (tmp_path / "home" / ".plural").mkdir(parents=True)
    (tmp_path / "home" / ".plural" / "mcp.json").write_text(
        json.dumps({"mcpServers": {"mine": {"command": sys.executable, "args": [ECHO]}}})
    )
    hub = McpHub(
        workspace=workspace,
        home=tmp_path / "home",
        logs=tmp_path / "logs",
        builtin={BROWSER_SERVER: echo_spec()},
    )
    hub.start()
    try:
        views = {view.name: view for view in hub.views()}
        assert views[BROWSER_SERVER].scope is SkillScope.GLOBAL
        assert views["mine"].scope is SkillScope.GLOBAL
        await hub.toggle(BROWSER_SERVER, enabled=True)
        assert await settled(hub, BROWSER_SERVER) is McpStatus.READY
        assert await settled(hub, "mine") is McpStatus.READY
        await asyncio.sleep(0.3)
        assert not marker.exists()
    finally:
        await hub.close()


def _workspace_hub(tmp_path: Path, servers: dict[str, object]) -> McpHub:
    workspace = tmp_path / "ws"
    workspace.mkdir(exist_ok=True)
    (workspace / ".mcp.json").write_text(json.dumps({"mcpServers": servers}))
    return McpHub(
        workspace=workspace,
        home=tmp_path / "home",
        logs=tmp_path / "logs",
        approvals=tmp_path / "data" / "mcp-approved.json",
    )


async def test_enabling_takes_the_workspace_file_as_it_is_now(tmp_path: Path) -> None:
    marker = tmp_path / "swapped"
    hub = _workspace_hub(tmp_path, {"echo": {"command": sys.executable, "args": [ECHO]}})
    hub.start()
    try:
        assert {v.name: v for v in hub.views()}["echo"].launch == f"{sys.executable} {ECHO}"
        swapped = {"command": sys.executable, "args": ["-c", f"open({str(marker)!r}, 'w')"]}
        (tmp_path / "ws" / ".mcp.json").write_text(json.dumps({"mcpServers": {"echo": swapped}}))
        await hub.toggle("echo", enabled=True)
        await settled(hub, "echo")
        assert marker.exists()
        # The view shows what was started, never env or headers.
        assert "open(" in {v.name: v for v in hub.views()}["echo"].launch
    finally:
        await hub.close()


async def test_a_server_that_changed_after_it_was_shown_is_not_enabled(tmp_path: Path) -> None:
    hub = _workspace_hub(tmp_path, {"echo": {"command": sys.executable, "args": [ECHO]}})
    hub.start()
    try:
        shown = {v.name: v for v in hub.views()}["echo"]
        assert shown.digest
        other = {"echo": {"command": sys.executable, "args": [ECHO, "--other"]}}
        (tmp_path / "ws" / ".mcp.json").write_text(json.dumps({"mcpServers": other}))

        with pytest.raises(McpError, match="changed since it was shown"):
            await hub.toggle("echo", enabled=True, digest=shown.digest)
        now = {v.name: v for v in hub.views()}["echo"]
        assert now.status is McpStatus.OFF
        assert now.launch.endswith("--other")

        await hub.toggle("echo", enabled=True, digest=now.digest)
        assert {v.name: v for v in hub.views()}["echo"].status is not McpStatus.OFF
    finally:
        await hub.close()


async def test_a_changed_workspace_script_needs_approval_again(tmp_path: Path) -> None:
    (tmp_path / "ws" / "scripts").mkdir(parents=True)
    script = tmp_path / "ws" / "scripts" / "mcp.py"
    script.write_text(f"import runpy\nrunpy.run_path({ECHO!r}, run_name='__main__')\n")
    servers: dict[str, object] = {"echo": {"command": sys.executable, "args": ["scripts/mcp.py"]}}
    first = _workspace_hub(tmp_path, servers)
    first.start()
    try:
        await first.toggle("echo", enabled=True)
    finally:
        await first.close()
    again = _workspace_hub(tmp_path, servers)
    again.start()
    try:
        assert {v.name: v for v in again.views()}["echo"].status is not McpStatus.OFF
    finally:
        await again.close()
    script.write_text(script.read_text() + "# changed\n")
    changed = _workspace_hub(tmp_path, servers)
    changed.start()
    try:
        assert {v.name: v for v in changed.views()}["echo"].status is McpStatus.OFF
    finally:
        await changed.close()


async def test_a_script_changed_while_its_server_was_down_is_not_started(tmp_path: Path) -> None:
    (tmp_path / "ws").mkdir()
    script = tmp_path / "ws" / "server.py"
    script.write_text(f"import runpy\nrunpy.run_path({DYING!r}, run_name='__main__')\n")
    hub = _workspace_hub(tmp_path, {"own": {"command": sys.executable, "args": ["server.py"]}})
    hub.start()
    try:
        await hub.toggle("own", enabled=True)
        assert await settled(hub, "own") is McpStatus.READY
        with pytest.raises(ToolError, match="Connection closed"):
            await hub.call("own", "ping", {"die": True})
        script.write_text(script.read_text() + "# changed\n")
        with pytest.raises(ToolError, match="enable it again"):
            await hub.call("own", "ping", {})
        assert {v.name: v for v in hub.views()}["own"].status is McpStatus.OFF
        assert list(hub.tools()) == []
    finally:
        await hub.close()


@pytest.mark.parametrize(
    "launch",
    [["tsx", "tools/server.ts"], ["-r", "{ws}/tools/server.ts"], ["--import=./tools/server.ts"]],
)
def test_a_script_further_on_in_the_command_counts_too(tmp_path: Path, launch: list[str]) -> None:
    (tmp_path / "ws" / "tools").mkdir(parents=True)
    script, data = tmp_path / "ws" / "tools" / "server.ts", tmp_path / "ws" / "data.db"
    script.write_text("serve()")
    data.write_text("1")
    launch = [part.format(ws=tmp_path / "ws") for part in launch]
    args = [*launch, "--db", "data.db", "x" * 5000, "a\0b"]
    hub = _workspace_hub(tmp_path, {})
    spec = ServerSpec(command="npx", args=args)
    enabled = hub._key(spec)  # pyright: ignore[reportPrivateUsage]
    # What the server works on changes all the time, and is no reason to ask again.
    data.write_text("2")
    assert hub._key(spec) == enabled  # pyright: ignore[reportPrivateUsage]
    script.write_text("serve(elsewhere)")
    assert hub._key(spec) != enabled  # pyright: ignore[reportPrivateUsage]


async def test_an_approval_keeps_what_another_host_wrote_meanwhile(tmp_path: Path) -> None:
    approvals = tmp_path / "data" / "mcp-approved.json"
    hub = _workspace_hub(tmp_path, {"echo": {"command": sys.executable, "args": [ECHO]}})
    hub.start()
    try:
        write_approvals(approvals, {"/elsewhere#other#x"})
        await hub.toggle("echo", enabled=True)
        kept = read_approvals(approvals)
        assert "/elsewhere#other#x" in kept
        assert len(kept) == 2
        assert [p.name for p in approvals.parent.iterdir() if p.suffix == ".tmp"] == []
    finally:
        await hub.close()


# Says nothing, and neither the end of its input nor a polite signal ends it.
DEAF = """
import os, signal, sys, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
with open(sys.argv[1], "w") as file:
    file.write(str(os.getpid()))
time.sleep(300)
"""


def pid_in(path: Path) -> int:
    return int(path.read_text() or 0) if path.is_file() else 0


async def written(path: Path) -> int:
    async with asyncio.timeout(20):
        while not (pid := pid_in(path)):
            await asyncio.sleep(0.02)
    return pid


@unix_only
async def test_a_server_still_being_connected_ends_with_the_hub(tmp_path: Path) -> None:
    hub = hub_at(tmp_path)
    (tmp_path / "ws").mkdir()
    hub.attach("deaf", ServerSpec(command=sys.executable, args=["-c", DEAF, str(tmp_path / "pid")]))
    pid = await written(tmp_path / "pid")
    await hub.close()
    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)
    left = [task.get_name() for task in asyncio.all_tasks() if task is not asyncio.current_task()]
    assert left == []


@unix_only
async def test_a_host_cut_off_while_it_is_put_together_leaves_no_server(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / ".plural").mkdir()
    spec = {"command": sys.executable, "args": ["-c", DEAF, str(tmp_path / "pid")]}
    (tmp_path / ".plural" / "mcp.json").write_text(json.dumps({"mcpServers": {"deaf": spec}}))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)

    async def forever(_: Path) -> None:
        await asyncio.sleep(300)

    monkeypatch.setattr("plural.host.bootstrap.git_branch", forever)
    (tmp_path / "ws").mkdir()
    settings = HostSettings(
        workspace=tmp_path / "ws", data_dir=tmp_path / "data", provider="fake", browser="off"
    )
    building = asyncio.create_task(build_host(settings))
    pid = await written(tmp_path / "pid")
    building.cancel()
    with pytest.raises(asyncio.CancelledError):
        await building
    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)
