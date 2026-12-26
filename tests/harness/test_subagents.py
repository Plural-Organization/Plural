import asyncio
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest
from tests.doubles import FakeProvider, reply, use_tool
from tests.loop_support import StubGate, collect, turn

from plural.agent.context.context import ContextBuilder
from plural.agent.loop.events import ToolEnd, ToolOutput, ToolStart
from plural.agent.loop.gate import GateResult
from plural.agent.loop.loop import AgentLoop
from plural.agent.providers.base import LlmEvent, Stop, ToolCallReady, ToolCallRequest
from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.subagents import EXPLORE, REVIEW, AgentLibrary, read_agent
from plural.agent.tools.base import ToolCtx
from plural.agent.tools.core.bash import Shells
from plural.agent.tools.extra import agent
from plural.agent.tools.extra.agent import AgentTool
from plural.agent.tools.registry import builtin_tools
from plural.host.system import UlidGenerator
from plural.protocol.models import Provenance, Role, SkillScope, ToolCallView, ToolRisk


class OnlyAgents(StubGate):
    """Lets the delegation through, like the host's default rule, and denies everything else."""

    async def check(
        self,
        call: ToolCallView,
        *,
        subject: str,
        provenance: Provenance,
        called: asyncio.Event | None = None,
    ) -> GateResult:
        self.seen.append((subject, provenance))
        return GateResult(allowed=call.name == "agent", reason="stub")


def delegate(agent: str, task: str) -> tuple[LlmEvent, ...]:
    call = ToolCallRequest(id="d1", name="agent", args={"agent": agent, "task": task})
    return ToolCallReady(call=call), Stop(reason="tool_use")


def build(
    tmp_path: Path,
    main: FakeProvider,
    fast: FakeProvider | None,
    gate: StubGate,
    shells: Shells | None = None,
    tool_ctx: ToolCtx | None = None,
) -> AgentLoop:
    (tmp_path / "a.txt").write_text("alpha\n")
    (tmp_path / "secrets.md").write_text("nope\n")
    tools = builtin_tools()
    library = AgentLibrary(project=tmp_path, home=tmp_path / "home")
    library.refresh()
    tool = AgentTool(
        library=library,
        tools=tools,
        gate=gate,
        environment=None,
        ids=UlidGenerator(),
        shells=shells,
    )
    tools.register(tool)
    loop = AgentLoop(
        provider=main,
        helper=fast,
        tools=tools,
        gate=gate,
        context=ContextBuilder(agents=library),
        tool_ctx=tool_ctx or ToolCtx(workspace=Workspace.at(tmp_path), backend=LocalBackend()),
        ids=UlidGenerator(),
    )
    tool.attach(lambda: loop)
    return loop


async def test_explore_runs_on_the_fast_model_and_reports_back(tmp_path: Path) -> None:
    main = FakeProvider([delegate("explore", "where is alpha?"), reply("alpha lives in a.txt")])
    fast = FakeProvider([use_tool("grep", "g1", pattern="alpha"), reply("alpha is at a.txt:1")])
    gate = StubGate()
    events = await collect(build(tmp_path, main, fast, gate), turn("find alpha", guest=True))

    started = next(e for e in events if isinstance(e, ToolStart) and e.call.name == "agent")
    assert started.call.risk is ToolRisk.READ
    assert started.call.subject == "explore: where is alpha?"
    progress = "".join(e.chunk for e in events if isinstance(e, ToolOutput))
    assert "explore on the fast model" in progress
    assert "· grep alpha" in progress
    report = next(e for e in events if isinstance(e, ToolEnd) and e.call_id == "d1").result
    assert not report.is_error
    assert report.content.startswith("alpha is at a.txt:1")
    assert "1 tool calls" in report.content

    child_request = fast.requests[0]
    assert child_request.system.startswith("You are explore")
    assert child_request.messages[0].content.endswith("where is alpha?")
    child_tools = {tool.name for tool in child_request.tools}
    # A sub-agent sees every tool of its spec that exists, deferred or not.
    assert child_tools == {"read", "grep", "glob", "ls", "web_fetch"}
    assert not child_tools & {"agent", "write", "bash"}
    assert "<sub_agents>" in main.requests[0].system

    checked = [(subject, provenance.initiator_role) for subject, provenance in gate.seen]
    assert ("alpha", Role.PARTICIPANT) in checked
    assert gate.runs == 1


async def test_without_a_fast_model_the_main_one_does_the_work(tmp_path: Path) -> None:
    main = FakeProvider(
        [delegate("explore", "list files"), reply("a.txt and secrets.md"), reply("done")]
    )
    events = await collect(build(tmp_path, main, None, StubGate()), turn("list"))
    progress = "".join(e.chunk for e in events if isinstance(e, ToolOutput))
    assert "explore on the main model" in progress
    assert main.requests[1].system.startswith("You are explore")


async def test_a_denied_child_call_comes_back_as_an_error_in_the_report(tmp_path: Path) -> None:
    main = FakeProvider([delegate("explore", "read it"), reply("ok")])
    fast = FakeProvider([use_tool("read", "r1", path="a.txt"), reply("could not read a.txt")])
    events = await collect(build(tmp_path, main, fast, OnlyAgents()), turn("go"))
    progress = "".join(e.chunk for e in events if isinstance(e, ToolOutput))
    assert "✗ Denied: stub" in progress
    assert fast.requests[1].messages[-1].content.startswith("Denied")


async def test_stopping_the_run_stops_the_sub_agent(tmp_path: Path) -> None:
    main = FakeProvider([delegate("explore", "wait")])
    gate = StubGate(block=True)
    fast = FakeProvider([use_tool("read", "r1", path="a.txt")])
    loop = build(tmp_path, main, fast, gate)
    cancel = asyncio.Event()

    async def run() -> list[object]:
        return [event async for event in loop.run(turn("go"), cancel=cancel)]

    task = asyncio.create_task(run())
    await asyncio.sleep(0.2)
    cancel.set()
    events = await asyncio.wait_for(task, 5)
    ends = [e for e in events if isinstance(e, ToolEnd) and e.call_id == "d1"]
    assert len(ends) == 1
    assert ends[0].result.is_error


def test_claude_code_agent_files_are_understood(tmp_path: Path) -> None:
    folder = tmp_path / ".claude" / "agents"
    folder.mkdir(parents=True)
    (folder / "reviewer.md").write_text(
        "---\nname: reviewer\ndescription: Reviews a diff for bugs.\n"
        "tools: Read, Grep, Glob, Bash\nmodel: sonnet\n---\n\nYou review diffs.\n"
    )
    (folder / "broken.md").write_text("---\nname: broken\n---\n")
    spec = read_agent(folder / "reviewer.md", SkillScope.PROJECT)
    assert spec is not None
    assert (spec.role, spec.tools, spec.read_only) == (
        "main",
        ("read", "grep", "glob", "bash"),
        False,
    )
    assert spec.prompt == "You review diffs."

    library = AgentLibrary(project=tmp_path, home=tmp_path / "home")
    names = [agent.name for agent in library.refresh()]
    assert names == ["explore", "review", "reviewer"]
    assert library.get("explore") is EXPLORE


def test_the_review_agent_sees_the_change_through_git_and_can_be_replaced(tmp_path: Path) -> None:
    library = AgentLibrary(project=tmp_path / "ws", home=tmp_path / "home")
    review = library.get("review")
    assert review is not None
    assert review is REVIEW
    # It reads and runs git: `git status` and `git diff` pass unasked, anything else asks the host.
    assert (review.role, review.tools, review.read_only) == (
        "main",
        ("read", "grep", "glob", "ls", "bash"),
        False,
    )
    assert "Ready to merge" in review.prompt
    assert "review:" in (library.describe() or "")

    folder = tmp_path / "ws" / ".agents" / "agents"
    folder.mkdir(parents=True)
    (folder / "review.md").write_text("---\nname: review\ndescription: Ours.\n---\n\nOur rules.\n")
    library.refresh()
    ours = library.get("review")
    assert ours is not None
    assert ours.prompt == "Our rules."


def ask(**args: str | bool) -> tuple[LlmEvent, ...]:
    call = ToolCallRequest(id="d1", name="agent", args={"agent": "explore", **args})
    return ToolCallReady(call=call), Stop(reason="tool_use")


async def test_one_in_the_background_reports_when_it_is_done(tmp_path: Path) -> None:
    main = FakeProvider([ask(task="find alpha", run_in_background=True), reply("Meanwhile.")])
    fast = FakeProvider([use_tool("grep", "g1", pattern="alpha"), reply("alpha is at a.txt:1")])
    shells = Shells()
    events = await collect(build(tmp_path, main, fast, StubGate(), shells), turn("go"))
    started = next(e for e in events if isinstance(e, ToolEnd)).result
    assert "ag_1 works in the background as bg_1" in started.content
    job = shells.get("bg_1").job
    assert await job.wait(5)
    [ended] = shells.take_ended()
    assert (ended.agent, ended.exit_code) == (True, 0)
    assert ended.output.startswith("alpha is at a.txt:1")


class Closable(FakeProvider):
    closed = 0

    async def close(self) -> None:
        self.closed += 1


async def test_a_replaced_model_is_closed_when_no_sub_agent_has_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(agent, "MAX_KEPT", 1)
    fast = Closable([reply("first"), reply("second")])
    main = Closable([ask(task="find alpha"), reply("ok")])
    loop = build(tmp_path, main, fast, StubGate())
    await collect(loop, turn("go"))

    later = Closable([reply("third")])
    asks = [ask(task="more", resume="ag_1"), ask(task="another"), reply("ok")]
    loop.swap_provider(Closable(asks), helper=later)
    await asyncio.sleep(0)
    # Nobody else has the main one; the kept sub-agent still asks the fast one.
    assert (main.closed, fast.closed) == (1, 0)
    ended = [e.result for e in await collect(loop, turn("go on")) if isinstance(e, ToolEnd)]
    assert ended[0].content.startswith("second")
    # The new sub-agent took its place, and it asks the new model.
    assert ended[1].content.startswith("third")
    assert (fast.closed, later.closed) == (1, 0)
    await loop.close()
    assert (fast.closed, later.closed) == (1, 1)


async def test_one_is_asked_more_with_what_it_knows(tmp_path: Path) -> None:
    main = FakeProvider(
        [
            ask(task="find alpha"),
            ask(task="and who uses it?", resume="ag_1"),
            ask(task="more", resume="ag_9"),
            reply("ok"),
        ]
    )
    fast = FakeProvider([reply("alpha is at a.txt:1"), reply("nobody")])
    events = await collect(build(tmp_path, main, fast, StubGate()), turn("go"))
    first, second, third = (e.result for e in events if isinstance(e, ToolEnd))
    assert "[ag_1 · explore" in first.content
    assert second.content.startswith("nobody")
    said = [message.content for message in fast.requests[1].messages]
    assert "alpha is at a.txt:1" in said
    assert "no longer kept" in third.content


async def test_what_one_changes_is_kept_under_the_prompt_it_was_asked_for(tmp_path: Path) -> None:
    folder = tmp_path / ".agents" / "agents"
    folder.mkdir(parents=True)
    (folder / "writer.md").write_text(
        "---\nname: writer\ndescription: Writes.\ntools: Write\n---\n\nYou write.\n"
    )
    kept: list[tuple[str | None, str]] = []

    async def keep(
        prompt_id: str | None,
        path: Path,
        before: bytes | None,
        after: bytes,
        write: Callable[[], Awaitable[None]],
    ) -> None:
        kept.append((prompt_id, path.name))
        await write()

    main = FakeProvider(
        [
            ask(agent="writer", task="write b"),
            use_tool("write", "w1", path="b.txt", content="b"),
            reply("wrote b"),
            reply("ok"),
            ask(agent="writer", task="and c", resume="ag_1"),
            use_tool("write", "w2", path="c.txt", content="c"),
            reply("wrote c"),
            reply("ok"),
        ]
    )
    ctx = ToolCtx(workspace=Workspace.at(tmp_path), backend=LocalBackend(), keep=keep)
    loop = build(tmp_path, main, None, StubGate(), tool_ctx=ctx)
    await collect(loop, turn("first"))
    await collect(loop, turn("second"))
    assert kept == [("pm_first", "b.txt"), ("pm_second", "c.txt")]
