import base64
import json
import subprocess
import sys
from collections.abc import Iterable, Mapping
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from pydantic import JsonValue
from tests.doubles import FakeProvider, reply, use_tool
from tests.loop_support import StubGate, collect, turn

from plural.agent.context.context import ContextBuilder
from plural.agent.loop.events import ToolEnd, ToolOutput
from plural.agent.loop.gate import GateResult
from plural.agent.loop.loop import AgentLoop
from plural.agent.loop.tool_runner import PUT_OFF
from plural.agent.media import SHOWN
from plural.agent.providers.base import Stop, ToolCallReady, ToolCallRequest, ToolSchema
from plural.agent.providers.code_mode import FOLDED, MAX_PICTURES, CodeMode
from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import PreparedCall, Tool, ToolCtx, ToolResult
from plural.agent.tools.registry import Exposure, builtin_tools
from plural.host.system import UlidGenerator
from plural.protocol.models import ToolCallView, ToolRisk

CODE = """
import asyncio
a, b = await asyncio.gather(read(path="a.txt"), read(path="b.txt"))
await write(path="c.txt", content="gamma")
{"a": "alpha" in a, "b": "beta" in b}
"""


async def folded_loop(
    tmp_path: Path, provider: FakeProvider, gate: StubGate
) -> tuple[AgentLoop, CodeMode]:
    (tmp_path / "a.txt").write_text("alpha\n")
    (tmp_path / "b.txt").write_text("beta\n")
    tools = builtin_tools()
    code_mode = CodeMode(tools)
    await code_mode.start()
    tools.fold(FOLDED)
    tools.add_source(code_mode)
    loop = AgentLoop(
        provider=provider,
        tools=tools,
        gate=gate,
        context=ContextBuilder(tool_rules=tools.guidelines()),
        tool_ctx=ToolCtx(workspace=Workspace.at(tmp_path), backend=LocalBackend()),
        ids=UlidGenerator(),
    )
    return loop, code_mode


async def test_the_code_calls_the_folded_tools_and_each_call_is_checked(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("run_code", code=CODE), reply("done")])
    gate = StubGate()
    loop, code_mode = await folded_loop(tmp_path, provider, gate)
    try:
        events = await collect(loop, turn("go"))
    finally:
        await code_mode.close()

    declared = {schema.name for schema in provider.requests[0].tools}
    assert "run_code" in declared
    assert "bash" in declared
    assert declared.isdisjoint(FOLDED)
    assert "async def read(" in next(
        schema.description for schema in provider.requests[0].tools if schema.name == "run_code"
    )

    [end] = [event for event in events if isinstance(event, ToolEnd)]
    assert not end.result.is_error
    assert end.result.content == '{"a": true, "b": true}'
    assert (tmp_path / "c.txt").read_text() == "gamma"
    # The gate saw the code's call and each of the three it made.
    assert sorted(subject for subject, _ in gate.seen)[:3] == ["a.txt", "b.txt", "c.txt"]
    assert len(gate.seen) == 4
    shown = "".join(event.chunk for event in events if isinstance(event, ToolOutput))
    assert "read a.txt" in shown
    assert "write c.txt" in shown


async def test_a_failed_call_raises_in_the_code_and_a_denied_one_changes_nothing(
    tmp_path: Path,
) -> None:
    caught = 'try:\n    await read(path="missing.txt")\nexcept Exception:\n    out = "caught"\nout'
    provider = FakeProvider(
        [use_tool("run_code", code=caught), use_tool("run_code", code="1 +"), reply("done")]
    )
    loop, code_mode = await folded_loop(tmp_path, provider, StubGate())
    try:
        events = await collect(loop, turn("go"))
    finally:
        await code_mode.close()
    first, second = [event for event in events if isinstance(event, ToolEnd)]
    assert first.result.content == "caught"
    assert second.result.is_error


class WroteInstead(StubGate):
    """The host writes to the agent while the write waits for their yes."""

    async def check(self, call: ToolCallView, **asked: Any) -> GateResult:
        result = await super().check(call, **asked)
        return replace(result, allowed=False, put_off=True) if call.name == "write" else result


async def test_code_put_off_for_the_hosts_message_is_no_error_of_the_code(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("run_code", code=CODE), reply("done")])
    loop, code_mode = await folded_loop(tmp_path, provider, WroteInstead())
    try:
        events = await collect(loop, turn("go"))
    finally:
        await code_mode.close()
    [end] = [event for event in events if isinstance(event, ToolEnd)]
    assert end.result.called_away
    assert end.result.content.startswith(PUT_OFF)
    assert "Traceback" not in end.result.content


FIND = """
found = await search_tools(query="edit several places in one file")
names = [tool["name"] for tool in found]
described = await describe_tool(name="multi_edit")
await multi_edit(path="a.txt", edits=[{"old": "alpha", "new": "omega"}])
{"found": "multi_edit" in names, "described": "async def multi_edit(" in described}
"""


async def test_the_code_finds_and_calls_a_tool_the_model_was_never_shown(tmp_path: Path) -> None:
    provider = FakeProvider(
        [use_tool("run_code", code=FIND), use_tool("run_code", code="1"), reply("done")]
    )
    loop, code_mode = await folded_loop(tmp_path, provider, StubGate())
    try:
        events = await collect(loop, turn("go"))
    finally:
        await code_mode.close()

    first = next(event for event in events if isinstance(event, ToolEnd))
    assert first.result.content == '{"found": true, "described": true}'
    assert (tmp_path / "a.txt").read_text() == "omega\n"
    # Called from code, the deferred tool is still not declared to the model.
    assert "multi_edit" not in {schema.name for schema in provider.requests[-1].tools}
    description = next(s for s in provider.requests[0].tools if s.name == "run_code").description
    assert "async def multi_edit(" not in description
    assert "search_tools()" in description


async def test_tools_whose_names_differ_only_in_a_dash_are_both_called(tmp_path: Path) -> None:
    class Ping:
        guidelines: tuple[str, ...] = ()

        def __init__(self, name: str) -> None:
            self.name = name

        def schema(self) -> ToolSchema:
            return ToolSchema(name=self.name, description=f"Ping {self.name}", parameters={})

        def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall:
            async def run(_ctx: ToolCtx) -> ToolResult:
                return ToolResult(f"pong of {self.name}")

            return PreparedCall(name=self.name, risk=ToolRisk.READ, subject="", execute=run)

    here = [Ping("mcp__my-db__ping"), Ping("mcp__my_db__ping")]

    class Servers:
        def tools(self) -> Iterable[Tool]:
            return tuple(here)

    code = """
names = sorted([found["name"] for found in await search_tools(query="ping")])
[(await describe_tool(name=names[1])).split("(")[0], await mcp__my_db__ping()]
"""
    second = "await mcp__my_db__ping()"
    provider = FakeProvider(
        [use_tool("run_code", code=code), reply("ok"), use_tool("run_code", code=second)]
    )
    loop, code_mode = await folded_loop(tmp_path, provider, StubGate())
    loop._tools.add_source(Servers(), exposure=Exposure.DEFERRED)  # pyright: ignore[reportPrivateUsage]
    try:
        events = await collect(loop, turn("go"))
        # Alone, the other server has the plain name.
        here.pop()
        events += await collect(loop, turn("again"))
    finally:
        await code_mode.close()
    both, alone = (
        json.loads(e.result.content) if e.result.content[0] == "[" else e.result.content
        for e in events
        if isinstance(e, ToolEnd)
    )
    assert both[0].startswith("async def mcp__my_db__ping_")
    assert both[1] == "pong of mcp__my_db__ping"
    assert alone == "pong of mcp__my-db__ping"


async def test_a_failing_command_returns_its_output_to_the_code(tmp_path: Path) -> None:
    code = 'out = await bash(command="echo broken; exit 3")\n"[exit 3]" in out and "broken" in out'
    provider = FakeProvider([use_tool("run_code", code=code), reply("done")])
    loop, code_mode = await folded_loop(tmp_path, provider, StubGate())
    try:
        events = await collect(loop, turn("go"))
    finally:
        await code_mode.close()
    end = next(event for event in events if isinstance(event, ToolEnd))
    assert end.result.content == "true"


@pytest.mark.parametrize(
    ("code", "shown"),
    [('{"a"}', "a"), ("b'abc'", "abc"), ('{("a", 1): 2}', "('a', 1): 2")],
)
async def test_code_may_end_with_a_value_json_has_not(
    tmp_path: Path, code: str, shown: str
) -> None:
    provider = FakeProvider([use_tool("run_code", code=code), reply("done")])
    loop, code_mode = await folded_loop(tmp_path, provider, StubGate())
    try:
        events = await collect(loop, turn("go"))
    finally:
        await code_mode.close()
    end = next(event for event in events if isinstance(event, ToolEnd))
    assert not end.result.is_error
    assert shown in end.result.content


def test_a_sandbox_that_is_only_half_there_stops_the_host_with_a_fix() -> None:
    # As in a bundle that lost the module the sandbox's compiled part imports by itself. A fresh
    # process, since this one has the sandbox imported already.
    script = """
import asyncio, sys
sys.modules["pydantic_monty._binary"] = None
from plural.agent.tools.registry import builtin_tools
from plural.host.bootstrap import _code_mode
from plural.host.providers import ConfigError
try:
    asyncio.run(_code_mode(builtin_tools()))
except ConfigError as error:
    assert "install Plural again" in str(error)
else:
    raise AssertionError("the host started without its sandbox")
"""
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr


READ_A = 'await read(path="a.txt")'


async def test_run_code_calls_of_one_step_take_turns_in_the_sandbox(tmp_path: Path) -> None:
    calls = tuple(
        ToolCallReady(
            call=ToolCallRequest(
                id=f"call_{index}",
                name="run_code",
                # Each waits on a call, so the three are in the sandbox at once.
                args={"code": f'await bash(command="sleep 0.{index + 1}")\n"alpha" in {READ_A}'},
            )
        )
        for index in range(3)
    )
    provider = FakeProvider([(*calls, Stop(reason="tool_use")), reply("done")])
    loop, code_mode = await folded_loop(tmp_path, provider, StubGate())
    try:
        events = await collect(loop, turn("go"))
    finally:
        await code_mode.close()
    ends = [event for event in events if isinstance(event, ToolEnd)]
    assert [end.result.content for end in ends] == ["true"] * 3


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 40


async def shown_by(tmp_path: Path, code: str) -> tuple[ToolResult, FakeProvider]:
    provider = FakeProvider([use_tool("run_code", code=code), reply("done")])
    loop, code_mode = await folded_loop(tmp_path, provider, StubGate())
    try:
        events = await collect(loop, turn("go"))
    finally:
        await code_mode.close()
    [end] = [event for event in events if isinstance(event, ToolEnd)]
    return end.result, provider


async def test_the_model_sees_the_pictures_and_pdfs_the_code_reads(tmp_path: Path) -> None:
    pdf = b"%PDF-1.7 x"
    (tmp_path / "shot.png").write_bytes(PNG)
    (tmp_path / "a.pdf").write_bytes(pdf)
    # Whether or not the code returns what the calls gave it.
    code = 'await read(path="shot.png")\nawait read(path="a.pdf")\n"ok"'
    result, provider = await shown_by(tmp_path, code)
    assert result.content == f"ok\n[{SHOWN}, in this order: shot.png, a.pdf]"
    assert [(image.media_type, base64.b64decode(image.data)) for image in result.images] == [
        ("image/png", PNG),
        ("application/pdf", pdf),
    ]
    # This model takes no PDFs: it is sent the picture, and told of the other.
    [answered] = [message for message in provider.requests[-1].messages if message.role == "tool"]
    assert [image.media_type for image in answered.images] == ["image/png"]
    assert "1 PDF(s) left out" in answered.content


async def test_code_that_reads_a_folder_of_pictures_shows_only_so_many(tmp_path: Path) -> None:
    for number in range(MAX_PICTURES + 1):
        (tmp_path / f"{number}.png").write_bytes(PNG)
    code = f'for n in range({MAX_PICTURES + 1}):\n    await read(path=f"{{n}}.png")\n"ok"'
    result, _ = await shown_by(tmp_path, code)
    assert len(result.images) == MAX_PICTURES
    assert f"not shown: {MAX_PICTURES}.png. Read fewer" in result.content


async def test_code_that_fails_shows_no_picture_and_says_so(tmp_path: Path) -> None:
    (tmp_path / "shot.png").write_bytes(PNG)
    result, _ = await shown_by(tmp_path, 'await read(path="shot.png")\n1 / 0')
    assert result.is_error
    assert result.images == ()
    assert "because the code failed" in result.content


async def test_the_code_may_name_every_argument_of_a_tool(tmp_path: Path) -> None:
    """`context` is also what the wrapper around a tool is given."""
    code = 'out = await grep(pattern="alpha", path="a.txt", context=2)\n"alpha" in out'
    provider = FakeProvider([use_tool("run_code", code=code), reply("done")])
    loop, code_mode = await folded_loop(tmp_path, provider, StubGate())
    try:
        events = await collect(loop, turn("go"))
    finally:
        await code_mode.close()
    end = next(event for event in events if isinstance(event, ToolEnd))
    assert end.result.content == "true"
