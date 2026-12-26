import asyncio
from collections.abc import Callable, Sequence
from pathlib import Path

from plural.agent.context.context import ContextBuilder
from plural.agent.loop.events import AgentEvent
from plural.agent.loop.gate import FolderResult, GateResult
from plural.agent.loop.hooks import LoopHooks
from plural.agent.loop.loop import AgentLoop, LoopLimits
from plural.agent.loop.messages import UserTurn
from plural.agent.providers.base import LLMProvider
from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import Tool, ToolCtx
from plural.agent.tools.registry import builtin_tools
from plural.core.provenance import direct, from_proposal, is_guest_originated
from plural.host.system import UlidGenerator
from plural.protocol.models import Actor, ActorKind, Provenance, Role, ToolCallView, Usage


class StubGate:
    def __init__(
        self, *, allowed: bool = True, block: bool = False, limit: str | None = None
    ) -> None:
        self.allowed = allowed
        self.block = block
        self.limit = limit
        self.runs = 0
        self.seen: list[tuple[str, Provenance]] = []
        self.calls: list[ToolCallView] = []
        self.folders: list[tuple[str, bool, Provenance]] = []
        self.folder_answer = FolderResult(False, False, "stub refused the folder")

    def begin_run(self) -> None:
        self.runs += 1

    async def ask_folder(
        self,
        call: ToolCallView,
        *,
        folder: Path,
        write: bool,
        provenance: Provenance,
        called: asyncio.Event | None = None,
    ) -> FolderResult:
        self.folders.append((str(folder), write, provenance))
        return self.folder_answer

    async def check(
        self,
        call: ToolCallView,
        *,
        subject: str,
        provenance: Provenance,
        called: asyncio.Event | None = None,
    ) -> GateResult:
        self.seen.append((subject, provenance))
        self.calls.append(call)
        if self.block:
            await asyncio.Event().wait()
        return GateResult(allowed=self.allowed, reason="stub")

    def turn_limit(self, *, usage: Usage, provenance: Provenance) -> str | None:
        return self.limit

    def team_content(self, provenance: Provenance) -> bool:
        # As the real gate in its default mode: the host's own runs, not a guest's.
        return not is_guest_originated(provenance)


def turn(text: str, *, guest: bool = False) -> UserTurn:
    provenance = from_proposal("p_alia", Role.PARTICIPANT) if guest else direct("p_host", Role.HOST)
    name = "Alia" if guest else "Host"
    actor = Actor(id=provenance.initiator_id, kind=ActorKind.HUMAN, name=name)
    return UserTurn(id=f"pm_{text}", author=actor, provenance=provenance, text=text)


def make_loop(
    tmp_path: Path,
    provider: LLMProvider,
    gate: StubGate,
    limits: LoopLimits | None = None,
    helper: LLMProvider | None = None,
    hooks: LoopHooks | None = None,
    context: ContextBuilder | None = None,
    extra: Sequence[Tool] = (),
    steps_left: Callable[[], str] | None = None,
) -> AgentLoop:
    (tmp_path / "a.txt").write_text("alpha\n")
    tools = builtin_tools()
    for tool in extra:
        tools.register(tool)
    return AgentLoop(
        provider=provider,
        tools=tools,
        gate=gate,
        context=context or ContextBuilder(),
        tool_ctx=ToolCtx(workspace=Workspace.at(tmp_path), backend=LocalBackend()),
        ids=UlidGenerator(),
        limits=limits,
        helper=helper,
        hooks=hooks,
        steps_left=steps_left,
    )


async def collect(loop: AgentLoop, prompt: UserTurn) -> list[AgentEvent]:
    return [event async for event in loop.run(prompt, cancel=asyncio.Event())]
