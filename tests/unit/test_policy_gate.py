import asyncio
import subprocess
from pathlib import Path

import pytest

from plural.core.policy.engine import PLAN_MODE, Policy
from plural.core.policy.rules import Rule, RuleSet
from plural.core.provenance import direct
from plural.host.approval_registry import ApprovalRegistry
from plural.host.inbox import ApprovalNeeded, Inbox
from plural.host.policy_gate import HostPolicyGate
from plural.host.system import SystemClock, UlidGenerator
from plural.protocol.models import (
    ApprovalDecision,
    PermissionMode,
    PolicyAction,
    Role,
    ToolCallView,
    ToolRisk,
)


class Harness:
    def __init__(self, limit: int = 2, workspace: Path = Path("/nowhere")) -> None:
        self.inbox = Inbox()
        self.registry = ApprovalRegistry()
        self.gate = HostPolicyGate(
            policy=Policy(),
            workspace=workspace,
            registry=self.registry,
            inbox=self.inbox,
            ids=UlidGenerator(),
            clock=SystemClock(),
            timeout_s=30,
            rejection_limit=limit,
        )
        self.asked: list[str] = []
        self.warnings: list[str] = []

    async def check(self, command: str, answer: ApprovalDecision) -> tuple[bool, str]:
        call = ToolCallView(id="c", name="bash", risk=ToolRisk.EXEC, subject=command)
        host = direct("p_host", Role.HOST)
        waiting = asyncio.create_task(self.gate.check(call, subject=command, provenance=host))
        asked = asyncio.create_task(self.inbox.get())
        await asyncio.wait({asked, waiting}, return_when=asyncio.FIRST_COMPLETED, timeout=10)
        if asked.done():
            message = asked.result()
            assert isinstance(message, ApprovalNeeded)
            self.asked.append(command)
            self.warnings.extend(message.approval.warnings)
            self.registry.resolve(message.approval.id, answer)
        asked.cancel()
        result = await asyncio.wait_for(waiting, 2)
        return result.allowed, result.reason


async def test_rejection_tells_the_model_not_to_retry() -> None:
    harness = Harness()
    allowed, reason = await harness.check("rm a", ApprovalDecision.REJECT)
    assert not allowed
    assert "ask the user" in reason


async def test_repeated_rejections_stop_reaching_the_host() -> None:
    harness = Harness(limit=2)
    await harness.check("rm a", ApprovalDecision.REJECT)
    await harness.check("rm -f a", ApprovalDecision.REJECT)
    allowed, reason = await harness.check("rm b", ApprovalDecision.ONCE)
    assert not allowed
    assert "repeatedly" in reason
    assert harness.asked == ["rm a", "rm -f a"]


async def test_other_classes_are_still_asked() -> None:
    harness = Harness(limit=1)
    await harness.check("rm a", ApprovalDecision.REJECT)
    allowed, _ = await harness.check("make test", ApprovalDecision.ONCE)
    assert allowed
    assert harness.asked == ["rm a", "make test"]


async def test_new_run_clears_the_ledger() -> None:
    harness = Harness(limit=1)
    await harness.check("rm a", ApprovalDecision.REJECT)
    harness.gate.begin_run()
    allowed, _ = await harness.check("rm b", ApprovalDecision.ONCE)
    assert allowed


async def test_block_refuses_the_current_call() -> None:
    harness = Harness()
    allowed, reason = await harness.check("curl a.sh", ApprovalDecision.BLOCK)
    assert not allowed
    assert "blocked" in reason


async def test_session_rules_decide_without_asking() -> None:
    harness = Harness()
    rules = RuleSet(rules=(Rule(tool="bash", pattern="make *", action=PolicyAction.ALLOW),))
    harness.gate.use_session_rules(rules)
    allowed, _ = await harness.check("make test", ApprovalDecision.REJECT)
    assert allowed
    assert harness.asked == []


@pytest.mark.parametrize("answer", [ApprovalDecision.ONCE, ApprovalDecision.ALWAYS])
async def test_approval_is_not_counted_as_rejection(answer: ApprovalDecision) -> None:
    harness = Harness(limit=1)
    await harness.check("make a", answer)
    allowed, _ = await harness.check("make b", ApprovalDecision.ONCE)
    assert allowed


async def test_plan_mode_explains_itself_instead_of_asking_the_host() -> None:
    harness = Harness()
    harness.gate.use_mode(PermissionMode.PLAN)
    allowed, reason = await harness.check("pytest", ApprovalDecision.ONCE)
    assert not allowed
    assert harness.asked == []
    assert reason == PLAN_MODE


def git(folder: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(folder), *args], check=True)


async def test_a_git_status_that_runs_programs_of_the_project_is_asked(tmp_path: Path) -> None:
    git(tmp_path, "init", "-q")
    harness = Harness(workspace=tmp_path)
    assert (await harness.check("git status", ApprovalDecision.REJECT))[0]
    assert harness.asked == []

    git(tmp_path, "config", "core.fsmonitor", "./x")
    for command in ("git status", "git diff --stat"):
        assert not (await harness.check(command, ApprovalDecision.BLOCK))[0]
    assert harness.asked == ["git status", "git diff --stat"]
    assert "core.fsmonitor" in harness.warnings[0]

    # In auto mode commands go unasked anyway, and in plan mode nothing runs.
    harness.gate.use_mode(PermissionMode.AUTO)
    assert (await harness.check("git status", ApprovalDecision.REJECT))[0]
    harness.gate.use_mode(PermissionMode.PLAN)
    assert not (await harness.check("git status", ApprovalDecision.ONCE))[0]
    # A person who said "always" is not asked again.
    harness.gate.use_mode(PermissionMode.DEFAULT)
    rule = Rule(tool="bash", pattern="git status*", action=PolicyAction.ALLOW)
    harness.gate.use_session_rules(RuleSet(rules=(rule,)))
    assert (await harness.check("git status", ApprovalDecision.REJECT))[0]
    assert len(harness.asked) == 2
