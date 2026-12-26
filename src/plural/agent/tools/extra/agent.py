import asyncio
from collections import OrderedDict
from collections.abc import Callable, Coroutine, Mapping
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Final

import structlog
from pydantic import Field, JsonValue

from plural.agent.context.context import ContextBuilder, Environment
from plural.agent.loop.events import MessageEnd, RunEnd, ToolEnd, ToolStart
from plural.agent.loop.gate import FolderResult, GateResult, PolicyGate
from plural.agent.loop.loop import AgentLoop
from plural.agent.loop.messages import UserTurn
from plural.agent.providers.base import ToolSchema
from plural.agent.sandbox.base import OutputSink
from plural.agent.subagents import AgentLibrary, AgentSpec
from plural.agent.tools.base import (
    PreparedCall,
    ToolArgs,
    ToolCtx,
    ToolError,
    ToolResult,
    args_schema,
)
from plural.agent.tools.core.bash import MAX_BACKGROUND, Shells
from plural.agent.tools.registry import ToolRegistry
from plural.agent.tools.truncation import truncate_head
from plural.core.ports import IdGenerator
from plural.core.provenance import direct
from plural.protocol.models import (
    Actor,
    ActorKind,
    Provenance,
    Role,
    RunEndReason,
    SpanKind,
    ToolCallView,
    ToolRisk,
    Usage,
)

AGENT_TOOL: Final = "agent"
MAX_TASK: Final = 8000
# How many finished sub-agents can still be asked more.
MAX_KEPT: Final = 8
# How long one that is stopped has to stop by itself.
STOP_S: Final = 5.0

log = structlog.get_logger(__name__)


class AgentArgs(ToolArgs):
    agent: str = Field(description="Name of the sub-agent.")
    task: str = Field(
        min_length=1,
        max_length=MAX_TASK,
        description="The complete task, with everything the sub-agent needs to know.",
    )
    run_in_background: bool = Field(
        default=False,
        description=(
            "Go on without waiting: you are told its report when it is done. Only for a "
            "sub-agent that reads and changes nothing."
        ),
    )
    resume: str = Field(
        default="",
        max_length=20,
        description=(
            "The id of an earlier sub-agent, like ag_1, to ask it more: it still knows what it "
            "found. `agent` is then the same one."
        ),
    )


@dataclass(slots=True)
class _Kept:
    key: str
    spec: AgentSpec
    loop: AgentLoop
    model: str
    # From the call that starts or resumes it to its report.
    busy: bool


class AgentJob:
    """A sub-agent at work, as a background command is: what it does, then its report."""

    def __init__(self, stop: asyncio.Event) -> None:
        self.sink: OutputSink | None = None
        self._stop = stop
        self._said: list[str] = []
        self._task: asyncio.Task[None] | None = None
        self._failed = False

    def say(self, chunk: str) -> None:
        self._said.append(chunk)

    def start(self, work: Coroutine[Any, Any, ToolResult]) -> None:
        self._task = asyncio.create_task(self._run(work), name="sub-agent")

    async def _run(self, work: Coroutine[Any, Any, ToolResult]) -> None:
        try:
            result = await work
            # The report has it all: what it looked at on the way is not read again.
            self._said = [result.content]
        except ToolError as error:
            self._failed = True
            self._said.append(str(error))
        except Exception as error:
            log.exception("agent.background_failed")
            self._failed = True
            self._said.append(f"it failed: {error}")

    @property
    def done(self) -> bool:
        return self._task is not None and self._task.done()

    @property
    def exit_code(self) -> int | None:
        return int(self._failed) if self.done else None

    async def wait(self, timeout: float) -> bool:
        if self._task is not None:
            await asyncio.wait({self._task}, timeout=timeout)
        return self.done

    def output(self) -> tuple[str, int]:
        return "".join(self._said), 0

    def take_unread(self) -> tuple[str, int]:
        text = "".join(self._said)
        self._said = []
        return text, 0

    async def stop(self) -> None:
        self._stop.set()
        if self._task is not None and not await self.wait(STOP_S):
            self._task.cancel()
            await asyncio.wait({self._task})


class _SharedGate:
    """The parent's gate, without resetting the parent's rejection memory per sub-run."""

    def __init__(self, gate: PolicyGate) -> None:
        self._gate = gate

    def begin_run(self) -> None:
        return None

    async def ask_folder(
        self,
        call: ToolCallView,
        *,
        folder: Path,
        write: bool,
        provenance: Provenance,
        called: asyncio.Event | None = None,
    ) -> FolderResult:
        return await self._gate.ask_folder(
            call, folder=folder, write=write, provenance=provenance, called=called
        )

    async def check(
        self,
        call: ToolCallView,
        *,
        subject: str,
        provenance: Provenance,
        called: asyncio.Event | None = None,
    ) -> GateResult:
        return await self._gate.check(call, subject=subject, provenance=provenance, called=called)

    def turn_limit(self, *, usage: Usage, provenance: Provenance) -> str | None:
        return self._gate.turn_limit(usage=usage, provenance=provenance)

    def team_content(self, provenance: Provenance) -> bool:
        return self._gate.team_content(provenance)


class AgentTool:
    """Hands a task to a sub-agent loop and returns its report."""

    def __init__(
        self,
        *,
        library: AgentLibrary,
        tools: ToolRegistry,
        gate: PolicyGate,
        environment: Environment | None,
        ids: IdGenerator,
        shells: Shells | None = None,
    ) -> None:
        self._shells = shells if shells is not None else Shells()
        # The latest ones by id, each with its conversation, to be asked more.
        self._kept: OrderedDict[str, _Kept] = OrderedDict()
        self._made = 0
        self._library = library
        self._tools = tools
        self._gate = _SharedGate(gate)
        self._environment = environment
        self._ids = ids
        self._parent: Callable[[], AgentLoop] | None = None

    def attach(self, parent: Callable[[], AgentLoop]) -> None:
        self._parent = parent

    @property
    def name(self) -> str:
        return AGENT_TOOL

    def schema(self) -> ToolSchema:
        names = [agent.name for agent in self._library.agents]
        parameters = args_schema(AgentArgs)
        parameters["properties"]["agent"]["enum"] = names
        return ToolSchema(
            name=AGENT_TOOL,
            description=(
                "Hand a task to a sub-agent that works in its own context, often on a cheaper "
                "model, and returns a short report. Give it a complete, self-contained task. "
                "Several calls in one turn run in parallel. Check the lines a report cites "
                "before you change code based on it. To ask one more about what it found, resume "
                "it instead of starting over."
            ),
            parameters=parameters,
        )

    def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall:
        args = AgentArgs.model_validate(raw)
        spec = self._library.get(args.agent)
        if spec is None:
            known = ", ".join(agent.name for agent in self._library.agents)
            raise ToolError(f"no sub-agent named {args.agent}; have: {known}")
        risk = ToolRisk.READ if spec.read_only else ToolRisk.EXEC
        return PreparedCall(
            name=AGENT_TOOL,
            risk=risk,
            subject=f"{spec.name}: {' '.join(args.task.split())[:120]}",
            execute=lambda ctx: self.run(spec, args, ctx),
        )

    async def run(self, spec: AgentSpec, args: AgentArgs, ctx: ToolCtx) -> ToolResult:
        if self._parent is None:
            raise ToolError("sub-agents are not available on this host")
        parent = self._parent()
        if args.run_in_background:
            return self._leave_running(spec, args, ctx, parent)
        return await self._work(self._child(spec, args, ctx, parent), args.task, ctx, parent)

    def _leave_running(
        self, spec: AgentSpec, args: AgentArgs, ctx: ToolCtx, parent: AgentLoop
    ) -> ToolResult:
        if not spec.read_only:
            raise ToolError(
                f"{spec.name} can change things, so it is not left alone: run it without "
                "run_in_background"
            )
        if self._shells.running() >= MAX_BACKGROUND:
            raise ToolError(
                f"{MAX_BACKGROUND} commands and sub-agents already run in the background"
            )
        stop = asyncio.Event()
        job = AgentJob(stop)
        # Its own stop and no span: both end with the call that starts it, and it goes on.
        alone = replace(ctx, cancel=stop, emit=job.say, span=None)
        kept = self._child(spec, args, alone, parent)
        job.start(self._work(kept, args.task, alone, parent))
        key = self._shells.add(
            f"{spec.name}: {args.task}",
            job,
            about=f"{spec.name}: {' '.join(args.task.split())[:80]}",
            provenance=ctx.provenance,
            agent=True,
        )
        assert key is not None  # Room was checked above, and nothing ran in between.
        return ToolResult(
            f"[{kept.key} works in the background as {key}; you are told its report when it is "
            "done, so go on and do not wait for it. bash_kill stops it]"
        )

    def _child(self, spec: AgentSpec, args: AgentArgs, ctx: ToolCtx, parent: AgentLoop) -> "_Kept":
        if args.resume:
            kept = self._kept.get(args.resume)
            if kept is None:
                raise ToolError(f"{args.resume} is no longer kept; start a new sub-agent")
            if kept.spec.name != spec.name:
                raise ToolError(f"{args.resume} is {kept.spec.name}, not {spec.name}")
            if kept.busy:
                raise ToolError(f"{args.resume} is still working")
            self._kept.move_to_end(args.resume)
            kept.busy = True
            return kept
        provider = parent.helper if spec.role == "fast" and parent.helper else parent.provider
        model = "fast" if provider is parent.helper else "main"
        child = AgentLoop(
            provider=provider,
            tools=self._tools.subset(tool for tool in spec.tools if tool != AGENT_TOOL),
            gate=self._gate,
            context=ContextBuilder(system_prompt=spec.prompt, environment=self._environment),
            tool_ctx=replace(ctx, emit=_quiet),
            ids=self._ids,
            limits=replace(parent.limits, max_turns=spec.max_turns),
            dump=parent.dump,
            tracer=ctx.span.tracer if ctx.span is not None else None,
            span=ctx.span,
            role=model,
        )
        if ctx.span is not None:
            # The call's span becomes the sub-agent's: its model and tool calls open under it.
            ctx.span.set(kind=SpanKind.AGENT, name=spec.name, detail=args.task[:200], model=model)
        self._made += 1
        kept = _Kept(f"ag_{self._made}", spec, child, model, busy=True)
        parent.lend(provider)
        self._kept[kept.key] = kept
        while len(self._kept) > MAX_KEPT:
            _, oldest = self._kept.popitem(last=False)
            if not oldest.busy:
                parent.give_back(oldest.loop.provider)
        return kept

    async def _work(self, kept: "_Kept", task: str, ctx: ToolCtx, parent: AgentLoop) -> ToolResult:
        try:
            return await self._ask(kept, task, ctx, parent)
        finally:
            kept.busy = False
            if kept.key not in self._kept:
                parent.give_back(kept.loop.provider)

    async def _ask(self, kept: "_Kept", task: str, ctx: ToolCtx, parent: AgentLoop) -> ToolResult:
        spec, child, model = kept.spec, kept.loop, kept.model
        provenance = ctx.provenance or direct("p_host", Role.HOST)
        turn = UserTurn(
            # What it changes is part of the work on the room's prompt.
            id=ctx.prompt_id or self._ids.new("pm_"),
            author=Actor(id=provenance.initiator_id, kind=ActorKind.AGENT, name="main agent"),
            provenance=provenance,
            text=task,
        )
        ctx.emit(f"{spec.name} on the {model} model\n")
        report = ""
        calls = 0
        ending: RunEnd | None = None
        # The sub-agent's log lines name it and the model it runs on.
        with structlog.contextvars.bound_contextvars(agent=spec.name, agent_model=model):
            async for event in child.run(turn, cancel=ctx.cancel or asyncio.Event()):
                match event:
                    case ToolStart(call=call):
                        calls += 1
                        ctx.emit(f"· {call.name} {call.subject}\n")
                    case ToolEnd(result=result) if result.is_error:
                        ctx.emit(f"  ✗ {_first_line(result.content)}\n")
                    case MessageEnd(text=text) if text.strip():
                        report = text.strip()
                    case RunEnd() as end:
                        ending = end
                    case _:
                        pass
        usage = child.usage
        parent.spend(model, spec.name, usage, uses=1)
        tokens = usage.prompt_tokens + usage.output_tokens
        spent = f"{calls} tool calls · {tokens} tokens"
        footer = f"\n\n[{kept.key} · {spec.name} · {model} model · {spent}]"
        if ending is not None and ending.reason is RunEndReason.ABORTED:
            raise ToolError("the sub-agent was stopped")
        if not report:
            reason = ending.error if ending and ending.error else "it produced no report"
            raise ToolError(f"{spec.name} did not finish: {reason}")
        unfinished = ending is not None and ending.reason is not RunEndReason.STOP
        note = f"\n\n(unfinished: {ending.error or ending.reason})" if unfinished and ending else ""
        return ToolResult(truncate_head(report + note) + footer)


def _quiet(_chunk: str) -> None:
    return None


def _first_line(text: str) -> str:
    return text.splitlines()[0][:120] if text.strip() else "failed"
