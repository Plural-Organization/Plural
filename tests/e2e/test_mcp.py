import asyncio
import io
import sqlite3
import sys
import tarfile
from contextlib import AbstractAsyncContextManager, closing
from datetime import UTC, datetime
from pathlib import Path

import pytest
from pydantic import JsonValue

from plural.agent.providers.base import Stop, ToolCallReady, ToolCallRequest
from plural.client.connection import CommandRejected
from plural.protocol.commands import ApprovalRespond, McpAdd, McpToggle, PromptSubmit
from plural.protocol.envelope import ErrorCode
from plural.protocol.events import ApprovalRequested, McpChanged, RunEnded, ToolEnded
from plural.protocol.models import ApprovalDecision, McpStatus, SkillScope
from plural.storage.handover import DATABASE, HandoverManifest, pack
from plural.storage.sessions import fork_session, session_path
from plural.storage.sqlite_store import SqliteEventStore
from tests.doubles import FakeProvider, reply
from tests.e2e.support import Session, Watcher, running_session

ECHO = str(Path(__file__).parents[1] / "fixtures" / "echo_mcp.py")


def call(name: str, /, **args: JsonValue) -> tuple[ToolCallReady, Stop]:
    return ToolCallReady(call=ToolCallRequest(id="c1", name=name, args=args)), Stop(
        reason="tool_use"
    )


async def ready(watcher: Watcher, name: str) -> None:
    for _ in range(200):
        servers = {server.name: server for server in watcher.client.projection.state.mcp}
        if name in servers and servers[name].status is not McpStatus.CONNECTING:
            assert servers[name].status is McpStatus.READY, servers[name].error
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"{name} never connected")


async def test_the_host_connects_a_server_and_its_tools_ask_first(tmp_path: Path) -> None:
    provider = FakeProvider([call("mcp__echo__echo", text="hello"), reply("done")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")

        with pytest.raises(CommandRejected) as rejected:
            await guest.client.send(McpAdd(name="echo", command=sys.executable, args=(ECHO,)))
        assert rejected.value.error.code is ErrorCode.FORBIDDEN

        await owner.client.send(McpAdd(name="echo", command=sys.executable, args=(ECHO,)))
        await guest.next(McpChanged)
        await ready(guest, "echo")
        assert guest.client.projection.state.mcp[0].tools == 2

        await owner.client.send(PromptSubmit(text="say hello through mcp"))
        approval = (await owner.next(ApprovalRequested)).approval
        assert approval.call.name == "mcp__echo__echo"
        assert approval.call.subject == "echo/echo"
        await owner.client.send(
            ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
        )
        ended = await owner.next(ToolEnded)
        assert ended.ok
        assert ended.output == "echo: hello"
        await owner.next(RunEnded)
        # MCP tools are deferred: calling one by name loads it for the next request.
        assert all(tool.name != "mcp__echo__echo" for tool in provider.requests[0].tools)
        assert any(tool.name == "mcp__echo__echo" for tool in provider.requests[1].tools)

        await owner.client.send(McpToggle(name="echo", enabled=False))
        for _ in range(100):
            if guest.client.projection.state.mcp[0].status is McpStatus.OFF:
                break
            await asyncio.sleep(0.05)
        assert guest.client.projection.state.mcp[0].status is McpStatus.OFF


async def test_secrets_given_with_a_server_stay_out_of_the_room(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=FakeProvider()) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(
            McpAdd(
                name="echo",
                command=sys.executable,
                args=(ECHO, "--access-token", "tok-in-the-args-456"),
                env={"ECHO_TOKEN": "tok-very-secret-123"},
            )
        )
        await ready(guest, "echo")
        # What a workspace server runs is told; a server of the host's own is only named.
        await owner.client.send(
            McpAdd(name="own", command=sys.executable, args=(ECHO,), scope=SkillScope.GLOBAL)
        )
        await ready(guest, "own")
        servers = guest.client.projection.state.mcp
        assert [server.launch for server in servers] == [
            f"{sys.executable} {ECHO} --access-token [REDACTED]",
            "",
        ]
        got = "".join(event.model_dump_json() for event in guest.events)
        for secret in ("tok-very-secret-123", "tok-in-the-args-456"):
            assert secret not in got
            assert secret in (tmp_path / "ws" / ".mcp.json").read_text()


async def test_a_token_an_older_version_stored_does_not_come_back(tmp_path: Path) -> None:
    data, room, secret = tmp_path / "data", "r_an_old_log", "tok-in-an-old-log"

    def opened() -> AbstractAsyncContextManager[Session]:
        return running_session(
            tmp_path, relayed=False, provider=FakeProvider(), overrides={"room": room}
        )

    async with opened() as session:
        await session.owner()
    # As 0.4.14 wrote it: the line as it was typed, and the error that quotes it.
    old = (
        '{"type":"mcp.changed","servers":[{"name":"db","transport":"stdio","scope":"global",'
        f'"status":"failed","tools":3,"error":"no {secret}","launch":"db --key {secret}"}}]}}'
    )
    with closing(sqlite3.connect(session_path(data, room))) as log:
        log.execute(
            "INSERT INTO events (id, ts, actor_id, type, payload) VALUES (?, ?, ?, ?, ?)",
            ("e_old", datetime.now(UTC).isoformat(), "p_host", "mcp.changed", old),
        )
        log.execute("UPDATE meta SET value = '2' WHERE key = 'schema_version'")
        log.commit()
    fork_session(data, room, "r_forked_log", now=datetime.now(UTC))

    async with opened() as session:
        guest = await session.guest("Alia")
        assert secret not in "".join(event.model_dump_json() for event in guest.events)
        # What `history.get` and a client that comes back are sent.
        replayed = "".join(r.model_dump_json() for r in await session.host.store.read())
        assert '"name":"db"' in replayed
        assert secret not in replayed
        blob = pack(
            data,
            HandoverManifest(
                room=room,
                last_seq=1,
                host_key="",
                host_name="Host",
                former_host_id="p_old",
                successor_id="p_new",
                successor_name="Alia",
                created_at=datetime.now(UTC),
                database_sha256="",
            ),
        )
    with tarfile.open(fileobj=io.BytesIO(blob)) as archive:
        database = archive.extractfile(DATABASE)
        assert database is not None
        assert secret.encode() not in database.read()
    forked = await SqliteEventStore.open(session_path(data, "r_forked_log"))
    try:
        assert all(secret not in record.model_dump_json() for record in await forked.read())
    finally:
        await forked.close()


async def test_the_agent_connects_a_server_once_the_host_says_yes(tmp_path: Path) -> None:
    provider = FakeProvider(
        [call("mcp_add", name="echo", command=sys.executable, args=[ECHO]), reply("connected")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="connect the echo server"))
        approval = (await owner.next(ApprovalRequested)).approval
        assert approval.call.name == "mcp_add"
        assert approval.call.subject == f"echo: {sys.executable} {ECHO}"
        assert owner.client.projection.state.mcp == ()

        await owner.client.send(
            ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
        )
        ended = await owner.next(ToolEnded)
        assert ended.ok, ended.output
        assert "connected with 2 tools" in ended.output
        await owner.next(RunEnded)
        await ready(owner, "echo")


async def test_a_guest_run_cannot_connect_a_server(tmp_path: Path) -> None:
    provider = FakeProvider(
        [call("mcp_add", name="echo", command=sys.executable, args=[ECHO]), reply("refused")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await guest.client.send(PromptSubmit(text="connect the echo server"))
        ended = await owner.next(ToolEnded)
        await owner.next(RunEnded)
        assert not ended.ok
        assert "only a run the host started" in ended.output
        assert owner.client.projection.state.mcp == ()
        assert not any(isinstance(event, ApprovalRequested) for event in owner.events)
