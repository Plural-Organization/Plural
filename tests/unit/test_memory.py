"""What the agent keeps about a project."""

from pathlib import Path

import pytest

from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import ToolCtx, ToolError
from plural.agent.tools.extra.memory import MAX_NOTES, ProjectMemory, RememberArgs, RememberTool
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


async def test_a_change_touches_one_line_and_leaves_what_people_wrote(tmp_path: Path) -> None:
    file = tmp_path / ".plural" / "memory.md"
    file.parent.mkdir()
    long = "x" * 400
    around = "# Ours\r\n\r\nRead this first.\r\n* Tabs,  not spaces\r\n  - Port 8080\r\n"
    file.write_bytes(f"{around}- {long}\r\n\r\n1. A step\r\n".encode())
    memory = ProjectMemory(tmp_path)
    assert memory.notes() == ["Tabs, not spaces", "Port 8080", long[:300]]

    await remember(tmp_path, "Ask Dana")
    kept = f"{around}- {long}\r\n- Ask Dana\r\n\r\n1. A step\r\n"
    assert file.read_bytes().decode() == kept
    await remember(tmp_path, "Port 9090", replaces="Port 8080")
    await remember(tmp_path, replaces="Tabs, not spaces")
    kept = kept.replace("8080", "9090").replace("* Tabs,  not spaces\r\n", "")
    assert file.read_bytes().decode() == kept


async def test_more_notes_than_fit_are_all_kept(tmp_path: Path) -> None:
    file = tmp_path / ".plural" / "memory.md"
    file.parent.mkdir()
    lines = [f"- note {number}" for number in range(MAX_NOTES + 10)]
    # No line end after the last one, as some editors leave it.
    file.write_text("\n".join(lines))
    assert len(ProjectMemory(tmp_path).notes()) == MAX_NOTES
    with pytest.raises(ToolError, match="kept already"):
        await remember(tmp_path, "one more")
    await remember(tmp_path, "the last", replaces=f"note {MAX_NOTES + 9}")
    assert file.read_text().splitlines() == [*lines[:-1], "- the last"]


async def test_a_file_it_cannot_write_back_whole_is_left_alone(tmp_path: Path) -> None:
    file = tmp_path / ".plural" / "memory.md"
    file.parent.mkdir()
    raw = "- Тесты\n".encode("cp1251")
    file.write_bytes(raw)
    with pytest.raises(ToolError, match="not UTF-8"):
        await remember(tmp_path, "x")
    assert file.read_bytes() == raw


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
    for name in ("remember", "skill_install", "task_create"):
        call = ToolInvocation(name=name, risk=ToolRisk.WRITE, subject="x")
        for role in (Role.HOST, Role.PARTICIPANT):
            decision = evaluate(Policy(mode=mode), call, direct("p_1", role))
            assert (decision.action, decision.destructive) == (PolicyAction.ASK, True)
    for told in (".plural/memory.md", ".agents/agents/explore.md", ".codex/config.toml"):
        assert is_write_protected(Path(told))
