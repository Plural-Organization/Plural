"""Runs the tool calls of one model turn: validation, the folder and approval gates, the call
itself with its streamed output, and the events that tell the session about each step."""

import asyncio
import time
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from dataclasses import replace
from functools import partial
from typing import Final

import structlog
from pydantic import JsonValue, ValidationError

from plural.agent.loop.events import AgentEvent, ToolEnd, ToolOutput, ToolStart
from plural.agent.loop.gate import GateResult, PolicyGate
from plural.agent.loop.hooks import LoopHooks, NoHooks
from plural.agent.loop.interrupt import Interrupted, TimedOut, interruptible
from plural.agent.providers.base import ToolCallRequest, whole
from plural.agent.sandbox.base import ExecutionBackend, SandboxError, Workspace
from plural.agent.tools.base import PreparedCall, ToolCtx, ToolError, ToolResult
from plural.agent.tools.registry import ToolRegistry, UnknownTool
from plural.agent.tracing import OUTPUT_CHARS, Span, args_input, clip
from plural.core.provenance import is_guest_originated
from plural.protocol.models import Provenance, SpanKind, SpanStatus, ToolCallView, ToolRisk

log = structlog.get_logger(__name__)

ABORTED = "Not executed: run aborted"


def _failed(tool: str, error: Exception) -> ToolResult:
    """One call that fails, for whatever reason, is a result the model reads: the run goes on."""
    if not isinstance(error, (ToolError, SandboxError, OSError, UnicodeError)):
        log.error("tool.failed", tool=tool, exc_info=error)
    return ToolResult(f"{type(error).__name__}: {error}", is_error=True)


PUT_OFF: Final = (
    "Not executed: this needs the host's yes, and the host wrote to you instead of answering. Read "
    "and answer that first; then make the call again if it is still wanted."
)


class ToolRunner:
    def __init__(
        self,
        *,
        tools: ToolRegistry,
        gate: PolicyGate,
        tool_ctx: ToolCtx,
        timeout_s: float,
        hooks: LoopHooks | None = None,
    ) -> None:
        self._tools = tools
        self._hooks = hooks or NoHooks()
        self._gate = gate
        self._tool_ctx = tool_ctx
        self._timeout_s = timeout_s
        # The span tool calls open under: the run's, while one is going.
        self.span: Span | None = None
        # The prompt they are part of the work on: the last one the model was given.
        self.prompt_id: str | None = None
        self._nested_calls = 0
        # Set while a message somebody wrote waits for the calls that run now.
        self.wanted = asyncio.Event()
        # The same for a message of the host: a card that asks the host is put off for it.
        self.called = asyncio.Event()

    def nobody_waits(self) -> None:
        self.wanted.clear()
        self.called.clear()

    def groups(self, calls: Sequence[ToolCallRequest]) -> list[list[ToolCallRequest]]:
        groups: list[list[ToolCallRequest]] = []
        for call in calls:
            if groups and self._reads_only(call) and self._reads_only(groups[-1][0]):
                groups[-1].append(call)
            else:
                groups.append([call])
        return groups

    def _reads_only(self, call: ToolCallRequest) -> bool:
        if call.parse_error is not None:
            return False
        try:
            return self._tools.prepare(call).risk is ToolRisk.READ
        except (UnknownTool, ValidationError, ToolError):
            return False

    async def run_group(
        self, group: Sequence[ToolCallRequest], provenance: Provenance, cancel: asyncio.Event
    ) -> AsyncIterator[AgentEvent]:
        """Run calls that only read side by side, any other call alone, and yield their events
        as they come. Recording the results is the caller's."""
        if len(group) == 1:
            async for event in self._execute(group[0], provenance, cancel):
                yield event
            return
        queue: asyncio.Queue[AgentEvent | None] = asyncio.Queue()

        async def pump(call: ToolCallRequest) -> None:
            try:
                async for event in self._execute(call, provenance, cancel):
                    queue.put_nowait(event)
            finally:
                queue.put_nowait(None)

        tasks = [asyncio.create_task(pump(call)) for call in group]
        try:
            running = len(tasks)
            while running:
                event = await queue.get()
                if event is None:
                    running -= 1
                    continue
                yield event
        finally:
            for task in tasks:
                task.cancel()
            outcomes = await asyncio.gather(*tasks, return_exceptions=True)
        for outcome in outcomes:
            if isinstance(outcome, Exception):
                raise outcome

    def _backend(self, verdict: GateResult) -> ExecutionBackend:
        if not verdict.boxed:
            return self._tool_ctx.backend
        if self._tool_ctx.box is None:
            # Never outside instead: that is not what was allowed.
            raise RuntimeError("the call was allowed in the sandbox, and there is none")
        return self._tool_ctx.box

    async def _execute(
        self,
        call: ToolCallRequest,
        provenance: Provenance,
        cancel: asyncio.Event,
        *,
        nested: bool = False,
    ) -> AsyncIterator[AgentEvent]:
        if call.parse_error is not None:
            for event in self.skip(call, f"Invalid tool call: {call.parse_error}"):
                yield event
            return
        # The host may change the arguments; what it changes still goes through every check.
        call = await self._hooks.tool_args(call, provenance)
        try:
            prepared = self._tools.prepare(call, load=not nested)
        except (UnknownTool, ValidationError) as error:
            for event in self.skip(call, f"Invalid tool call: {error}"):
                yield event
            return
        except ToolError as error:
            # A tool that refuses the call before it starts tells the agent why; the run goes on.
            for event in self.skip(call, str(error)):
                yield event
            return
        view = ToolCallView(
            id=call.id,
            name=prepared.name,
            risk=prepared.risk,
            subject=prepared.subject,
            args=call.args,
        )
        yield ToolStart(view)
        span = (
            self.span.child(
                SpanKind.TOOL,
                prepared.name,
                detail=prepared.subject[:200],
                input=args_input(call.args),
            )
            if self.span
            else None
        )
        asked = time.monotonic()
        ran: float | None = None
        allowed = False
        workspace = self._tool_ctx.workspace
        try:
            reached = await interruptible(
                self._reach(prepared, view, provenance, workspace), cancel
            )
            # A file that makes other programs run things is the host's to approve, every time.
            protected = (
                reached.write_protected(prepared.reach.path)
                if isinstance(reached, Workspace) and prepared.reach and prepared.reach.write
                else None
            )
            if prepared.check is not None and isinstance(reached, Workspace):
                ready = replace(self._tool_ctx, workspace=reached)
                await interruptible(prepared.check(ready), cancel, self._timeout_s)
            asking = view if protected is None else view.model_copy(update={"protected": True})
            verdict = (
                reached
                if isinstance(reached, GateResult)
                else await interruptible(
                    self._gate.check(
                        asking, subject=prepared.subject, provenance=provenance, called=self.called
                    ),
                    cancel,
                )
            )
            if not isinstance(reached, GateResult):
                workspace = reached if protected is None else reached.unlocking(protected)
            allowed = verdict.allowed
            if span is not None and verdict.asked:
                # The wait for the host's answer, apart from the tool's own work.
                span.moment(SpanKind.APPROVAL, "approval", started=asked, ended=time.monotonic())
            if verdict.allowed:
                ran = time.monotonic()
                queue: asyncio.Queue[str] = asyncio.Queue()
                runner = asyncio.create_task(
                    self._invoke(
                        prepared,
                        cancel,
                        replace(
                            self._tool_ctx,
                            workspace=workspace,
                            backend=self._backend(verdict),
                            boxed=verdict.boxed,
                            emit=queue.put_nowait,
                            provenance=provenance,
                            prompt_id=self.prompt_id,
                            cancel=cancel,
                            # Code goes on after the call it makes, so its calls run to the end.
                            wanted=None if nested else self.wanted,
                            span=span,
                            call=partial(
                                self._nested, call.id, provenance, cancel, queue.put_nowait
                            ),
                        ),
                    )
                )
                try:
                    while not runner.done() or not queue.empty():
                        getter = asyncio.create_task(queue.get())
                        await asyncio.wait({runner, getter}, return_when=asyncio.FIRST_COMPLETED)
                        if getter.done():
                            yield ToolOutput(call.id, getter.result())
                        else:
                            getter.cancel()
                    result = runner.result()
                finally:
                    if not runner.done():
                        runner.cancel()
                        # A command is stopped before its run is over.
                        await asyncio.wait({runner})
                result = await interruptible(
                    self._hooks.tool_result(view, result, provenance), cancel
                )
            elif verdict.put_off:
                result = ToolResult(PUT_OFF, is_error=True, called_away=True)
            else:
                result = ToolResult(f"Denied: {verdict.reason}", is_error=True)
        except Interrupted:
            result = ToolResult(ABORTED, is_error=True)
        except Exception as error:
            result = _failed(prepared.name, error)
        # A file name on Linux need not be UTF-8, and a result with one in it is stored and sent.
        result = replace(result, content=whole(result.content))
        done = time.monotonic()
        if span is not None:
            status = (
                SpanStatus.DENIED
                if not allowed and result.content != ABORTED
                else SpanStatus.CANCELLED
                if result.content == ABORTED
                else SpanStatus.ERROR
                if result.is_error
                else SpanStatus.OK
            )
            span.end(
                status,
                chars=len(result.content),
                error=result.content[:300] if result.is_error else "",
                output=clip(result.content, OUTPUT_CHARS),
            )
        log.info(
            "tool.call",
            tool=prepared.name,
            risk=prepared.risk.value,
            allowed=allowed,
            error=result.is_error,
            chars=len(result.content),
            truncated="[truncated " in result.content,
            wait_ms=round(((ran or done) - asked) * 1000),
            run_ms=round((done - ran) * 1000) if ran is not None else None,
        )
        yield ToolEnd(call.id, result)

    async def _nested(
        self,
        parent: str,
        provenance: Provenance,
        cancel: asyncio.Event,
        emit: Callable[[str], None],
        name: str,
        args: Mapping[str, JsonValue],
    ) -> ToolResult:
        """Run a call a tool makes through another tool. It goes through every check a call of
        the model's does, and its steps show as output of the call that made it."""
        self._nested_calls += 1
        request = ToolCallRequest(id=f"{parent}.{self._nested_calls}", name=name, args=dict(args))
        result = ToolResult(ABORTED, is_error=True)
        async for event in self._execute(request, provenance, cancel, nested=True):
            match event:
                case ToolStart(call=view):
                    emit(f"{view.name} {view.subject}\n")
                case ToolOutput(chunk=text):
                    emit(text)
                case ToolEnd(result=ended):
                    result = ended
                case _:
                    pass
        return result

    async def _reach(
        self,
        prepared: PreparedCall,
        view: ToolCallView,
        provenance: Provenance,
        workspace: Workspace,
    ) -> Workspace | GateResult:
        """The workspace this call runs in: the usual one, or one with the folder it asked for
        opened. A call for a folder outside the workspace is the host's to allow before the call
        itself is put to the usual approval. The host's own runs open folders to read without a
        question; a write outside, and any call of a run with a guest's prompt in it, asks, in
        every mode; a protected folder is never opened."""
        reach = prepared.reach
        if reach is None:
            return workspace
        try:
            folder = workspace.outside(reach.path)
        except (OSError, ValueError, RuntimeError) as error:
            # No path at all, or links that lead round in a circle.
            return GateResult(allowed=False, reason=f"{reach.path!r} cannot be opened: {error}")
        if folder is None:
            return workspace
        if workspace.closed(folder):
            return GateResult(allowed=False, reason=f"{folder} is protected")
        if provenance.read_only:
            # A question from someone else's room, put here by this host's own app: its answer
            # goes back there, and nobody watches this room to be asked.
            return GateResult(
                allowed=False, reason=f"{folder} is outside the folder this question is about"
            )
        if not reach.write and not is_guest_originated(provenance):
            return workspace.granting(folder, write=reach.write)
        answer = await self._gate.ask_folder(
            view, folder=folder, write=reach.write, provenance=provenance, called=self.called
        )
        if answer.put_off:
            return GateResult(allowed=False, reason=answer.reason, put_off=True)
        if not answer.granted:
            return GateResult(allowed=False, reason=answer.reason)
        if reach.write and not answer.write:
            return GateResult(
                allowed=False,
                reason=f"the host opened {folder} for reading only, not for changes",
            )
        return workspace.granting(folder, write=answer.write)

    async def _invoke(
        self, prepared: PreparedCall, cancel: asyncio.Event, ctx: ToolCtx
    ) -> ToolResult:
        try:
            return await interruptible(prepared.execute(ctx), cancel, self._timeout_s)
        except Interrupted:
            raise
        except TimedOut:
            return ToolResult("Tool timed out", is_error=True)
        except Exception as error:
            return _failed(prepared.name, error)

    def skip(self, call: ToolCallRequest, reason: str) -> tuple[ToolStart, ToolEnd]:
        view = ToolCallView(id=call.id, name=call.name, risk=ToolRisk.EXEC, args=call.args)
        return ToolStart(view), ToolEnd(call.id, ToolResult(reason, is_error=True))
