"""What the agent keeps about a project."""

from pathlib import Path

import pytest

from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import ToolCtx, ToolError
from plural.agent.tools.extra.memory import ProjectMemory, RememberArgs, RememberTool
from plural.core.policy.engine import Policy, ToolInvocation, evaluate
from plural.core.provenance import direct
from plural.protocol.models import PermissionMode, PolicyAction, Role, ToolRisk
from plural.security.secrets import is_write_protected


async def remember(root: Path, note: str = "", replaces: str = "") -> str:
    ctx = ToolCtx(workspace=Workspace.at(root), backend=LocalBackend())
    tool = RememberTool(ProjectMemory(root))
    return (await tool.run(RememberArgs(note=note, replaces=replaces), ctx)).content


async def test_a_note_is_kept_changed_and_forgotten(tmp_path: Path) -> None:
    memory = ProjectMemory(tmp_path)
    assert memory.describe() is None
    await remember(tmp_path, "Tests run\nwith make check")
    await remember(tmp_path, "Deploys are on Fridays")
    assert memory.notes() == ["Tests run with make check", "Deploys are on Fridays"]
    assert "- Tests run with make check" in (memory.describe() or "")
    await remember(tmp_path, "Never deploy on Fridays", replaces="Deploys are on Fridays")
    await remember(tmp_path, replaces="Tests run with make check")
    assert memory.notes() == ["Never deploy on Fridays"]
    with pytest.raises(ToolError, match="no such note"):
        await remember(tmp_path, replaces="Something else")


async def test_a_link_in_its_place_is_left_alone(tmp_path: Path) -> None:
    other = tmp_path / "other.txt"
    other.write_text("mine\n")
    (tmp_path / ".plural").mkdir()
    (tmp_path / ".plural" / "memory.md").symlink_to(other)
    with pytest.raises(ToolError, match="link"):
        await remember(tmp_path, "x")
    assert other.read_text() == "mine\n"


@pytest.mark.parametrize("mode", [PermissionMode.AUTO, PermissionMode.DANGER])
def test_the_host_is_asked_in_every_mode(mode: PermissionMode) -> None:
    call = ToolInvocation(name="remember", risk=ToolRisk.WRITE, subject="x")
    for role in (Role.HOST, Role.PARTICIPANT):
        decision = evaluate(Policy(mode=mode), call, direct("p_1", role))
        assert (decision.action, decision.destructive) == (PolicyAction.ASK, True)
    assert is_write_protected(Path(".plural/memory.md"))
