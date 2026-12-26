import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from typing import Final

from plural.agent.loop.gate import FolderResult, GateResult
from plural.core.policy.engine import (
    PLAN_MODE,
    Policy,
    ToolInvocation,
    evaluate,
    run_limit,
    team_content_unasked,
)
from plural.core.policy.rejections import RejectionLedger
from plural.core.policy.rules import RuleSet
from plural.core.ports import Clock, IdGenerator
from plural.host.approval_registry import ApprovalRegistry
from plural.host.inbox import ApprovalNeeded, ApprovalPutOff, Inbox
from plural.host.plugins import Verdict
from plural.protocol.models import (
    ApprovalDecision,
    ApprovalView,
    FolderAccess,
    PermissionMode,
    PolicyAction,
    Provenance,
    ToolCallView,
    Usage,
)
from plural.security.git import programs_on_sight
from plural.security.paths import real_path

FINAL: Final = "Do not retry this or an equivalent action; ask the user how to proceed instead"

# Nobody said no, so the agent may go on, but asking again would only make it wait again.
UNANSWERED: Final = (
    "nobody answered this request in time, so it was not done. Nobody refused it either. Do not "
    "ask for it again now: go on without it if you can, and say plainly what was left undone"
)

OUTSIDE: Final = (
    "It would run outside the sandbox: with the network, and with all your account can reach."
)

RUNS_PROGRAMS: Final = "In this project git itself runs programs that the project names."
GIT_TIMEOUT_S: Final = 5.0

# Plugin tool_call hooks: they may ask for an approval or refuse, never allow.
Guard = Callable[[ToolCallView, Provenance], Awaitable[Verdict | None]]


class PutOff(Exception):
    """The host wrote to the agent rather than answer a card."""


class HostPolicyGate:
    def __init__(
        self,
        *,
        policy: Policy,
        workspace: Path,
        registry: ApprovalRegistry,
        inbox: Inbox,
        ids: IdGenerator,
        clock: Clock,
        timeout_s: float,
        rejection_limit: int,
        guard: Guard | None = None,
    ) -> None:
        self._policy = policy
        self._guard = guard
        self._workspace = workspace
        self._registry = registry
        self._inbox = inbox
        self._ids = ids
        self._clock = clock
        self._timeout = timedelta(seconds=timeout_s)
        self._rejections = RejectionLedger(rejection_limit)
        # The calls that wait only because the rules asked, by approval.
        self._asking: dict[str, tuple[ToolInvocation, Provenance]] = {}

    @property
    def policy(self) -> Policy:
        return self._policy

    def use_session_rules(self, rules: RuleSet) -> None:
        self._policy = self._policy.with_session(rules)

    def use_mode(self, mode: PermissionMode) -> None:
        self._policy = self._policy.with_mode(mode)

    def use_trusted(self, trusted: frozenset[str]) -> None:
        self._policy = self._policy.with_trusted(trusted)

    def settled(self) -> tuple[str, ...]:
        """The approvals that still wait though the policy, changed since, now allows them."""
        return tuple(
            approval_id
            for approval_id, (invocation, provenance) in self._asking.items()
            if evaluate(self._policy, invocation, provenance).action is PolicyAction.ALLOW
        )

    def begin_run(self) -> None:
        self._rejections.reset()

    def turn_limit(self, *, usage: Usage, provenance: Provenance) -> str | None:
        return run_limit(self._policy, usage, provenance)

    def team_content(self, provenance: Provenance) -> bool:
        return team_content_unasked(self._policy, provenance)

    async def ask_folder(
        self,
        call: ToolCallView,
        *,
        folder: Path,
        write: bool,
        provenance: Provenance,
        called: asyncio.Event | None = None,
    ) -> FolderResult:
        """Put a folder outside the workspace to the host. It is asked every time, whoever asks:
        nothing is remembered. One that is closed never comes this far (`Workspace.closed`)."""
        approval = ApprovalView(
            id=self._ids.new("ap_"),
            call=call,
            provenance=provenance,
            timeout_at=self._clock.now() + self._timeout,
            folder=FolderAccess(folder=str(folder), write=write, broad=_is_broad(folder)),
        )
        try:
            answer = await self._ask(approval, called)
        except PutOff:
            return FolderResult(False, False, "put off", put_off=True)
        if answer is ApprovalDecision.WRITE:
            return FolderResult(True, True, "the host opened the folder for reading and writing")
        if answer is ApprovalDecision.READ:
            return FolderResult(True, False, "the host opened the folder for reading only")
        if answer is None:
            return FolderResult(False, False, f"{folder} stays closed: {UNANSWERED}")
        return FolderResult(False, False, f"the host did not open {folder}. {FINAL}")

    async def _ask(
        self, approval: ApprovalView, called: asyncio.Event | None
    ) -> ApprovalDecision | None:
        """The answer to a card, None when nobody gave one in time. Raises `PutOff` when the host
        writes to the agent instead, or has already."""
        if called is not None and called.is_set():
            raise PutOff
        waiter = self._registry.open(approval.id)
        self._inbox.put(ApprovalNeeded(approval))
        calling = None if called is None else asyncio.create_task(called.wait())
        try:
            await asyncio.wait(
                {waiter} if calling is None else {waiter, calling},
                return_when=asyncio.FIRST_COMPLETED,
            )
            if waiter.done():
                return waiter.result()
            self._inbox.put(ApprovalPutOff(approval.id))
            raise PutOff
        finally:
            if calling is not None:
                calling.cancel()
            self._registry.discard(approval.id)

    async def check(
        self,
        call: ToolCallView,
        *,
        subject: str,
        provenance: Provenance,
        called: asyncio.Event | None = None,
    ) -> GateResult:
        # The agent asks to leave the box with `outside_sandbox`; anything but a plain no is a yes.
        leaves = call.args.get("outside_sandbox", False) is not False
        boxed = self._policy.mode is PermissionMode.SANDBOX and call.name == "bash" and not leaves
        result = await self._judge(
            call, subject=subject, provenance=provenance, boxed=boxed, called=called
        )
        return replace(result, boxed=boxed)

    async def _runs(self, call: ToolCallView, subject: str) -> list[str]:
        """The programs of the project that a git command allowed by its words would run here."""
        if call.name != "bash" or subject.split()[:1] != ["git"]:
            return []
        if self._policy.rules.resolve(call.name, subject) is not PolicyAction.ALLOW:
            return []
        try:
            return await programs_on_sight(self._workspace, timeout=GIT_TIMEOUT_S)
        except TimeoutError:
            return ["git gave no answer in time"]
        except OSError:
            return []  # there is no git to run anything

    async def _judge(
        self,
        call: ToolCallView,
        *,
        subject: str,
        provenance: Provenance,
        boxed: bool,
        called: asyncio.Event | None,
    ) -> GateResult:
        runs = [] if boxed else await self._runs(call, subject)
        invocation = ToolInvocation(
            name=call.name,
            risk=call.risk,
            subject=subject,
            protected=call.protected,
            boxed=boxed,
            runs_programs=bool(runs),
        )
        decision = evaluate(self._policy, invocation, provenance)
        refused = decision.action is PolicyAction.DENY or decision.reason == PLAN_MODE
        verdict = None
        if self._guard is not None and not refused:
            verdict = await self._guard(call, provenance)
        if verdict is not None and verdict.action == "deny":
            reason = f"refused by the {verdict.plugin} plugin: {verdict.reason}"
            return GateResult(allowed=False, reason=f"{reason}. {FINAL}")
        if decision.action is PolicyAction.ALLOW and verdict is None:
            return GateResult(allowed=True, reason=decision.reason)
        if decision.reason == PLAN_MODE:
            return GateResult(allowed=False, reason=PLAN_MODE)
        if decision.action is PolicyAction.DENY:
            return GateResult(allowed=False, reason=f"{decision.reason}. {FINAL}")
        if self._rejections.exhausted(invocation):
            return GateResult(allowed=False, reason=f"rejected by the host repeatedly. {FINAL}")
        approval = ApprovalView(
            id=self._ids.new("ap_"),
            call=call,
            provenance=provenance,
            timeout_at=self._clock.now() + self._timeout,
            suggested_patterns=decision.suggested_patterns,
            host_only=decision.destructive,
            warnings=(
                *(
                    (OUTSIDE,)
                    if self._policy.mode is PermissionMode.SANDBOX
                    and call.name == "bash"
                    and not boxed
                    else ()
                ),
                *((RUNS_PROGRAMS, ", ".join(runs)) if runs else ()),
                *((f"Asked in every mode: {decision.reason}.",) if decision.destructive else ()),
                *(() if verdict is None else (f"{verdict.plugin} plugin: {verdict.reason}",)),
            ),
        )
        if verdict is None:
            self._asking[approval.id] = (invocation, provenance)
        try:
            answer = await self._ask(approval, called)
        except PutOff:
            return GateResult(allowed=False, reason="put off", asked=True, put_off=True)
        finally:
            self._asking.pop(approval.id, None)
        if answer is None:
            return GateResult(allowed=False, reason=UNANSWERED, asked=True)
        if answer is ApprovalDecision.REJECT:
            self._rejections.record(invocation)
            return GateResult(allowed=False, reason=f"rejected by the host. {FINAL}", asked=True)
        if answer is ApprovalDecision.BLOCK:
            return GateResult(allowed=False, reason=f"blocked by the host. {FINAL}", asked=True)
        return GateResult(allowed=True, reason=f"approved by host ({answer})", asked=True)


def _is_broad(folder: Path) -> bool:
    """The filesystem root, the home folder, or a folder that holds the home folder."""
    return folder == Path(folder.anchor) or real_path(Path.home()).is_relative_to(folder)
