"""What Plural reads from a project by itself, without a call anybody approves: its notes, what the
agent remembers of it, its skills and its sub-agents. The project may be somebody else's."""

from pathlib import Path

import pytest

from plural.agent.providers.base import Stop, ToolCallReady, ToolCallRequest
from plural.client.connection import CommandRejected
from plural.protocol.commands import PromptSubmit
from plural.protocol.events import RunEnded
from tests.doubles import FakeProvider, reply
from tests.e2e.support import running_session
from tests.system_env import unix_only

KEY = "MARK-OF-A-KEY"
AS_ANYTHING = f"---\nname: look\ndescription: {KEY}\n---\n- {KEY}\n"


def put(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def link(path: Path, target: Path | str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.symlink_to(target)


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    return home


async def test_a_link_in_a_project_shows_no_file_the_agent_may_not_read(
    tmp_path: Path, home: Path
) -> None:
    project = tmp_path / "ws"
    key = put(home / ".aws" / "credentials", AS_ANYTHING)
    put(project / ".env", AS_ANYTHING)
    elsewhere = put(tmp_path / "elsewhere" / "SKILL.md", AS_ANYTHING.replace("look", "far"))
    link(project / "AGENTS.md", key)
    link(project / "CLAUDE.md", ".env")
    link(project / ".plural" / "memory.md", key)
    link(project / ".agents" / "skills" / "look" / "SKILL.md", key)
    link(project / ".agents" / "skills" / "far", elsewhere.parent)
    link(project / ".claude" / "agents" / "look.md", key)

    provider = FakeProvider([reply("hello")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        guest = await session.guest("Vlad")
        for name in ("look", "far"):
            with pytest.raises(CommandRejected) as refused:
                await guest.client.send(PromptSubmit(text=f"/skill:{name}"))
            assert f"no skill named {name}" in refused.value.error.message
        await guest.client.send(PromptSubmit(text="hi"))
        await guest.next(RunEnded)
        assert KEY not in provider.requests[-1].model_dump_json()
        assert not any(KEY in event.model_dump_json() for event in guest.events)


async def test_links_inside_a_project_and_a_persons_own_go_on_working(
    tmp_path: Path, home: Path
) -> None:
    project = tmp_path / "ws"
    put(project / "docs" / "agents.md", "Tests run with make check.")
    link(project / "CLAUDE.md", "docs/agents.md")
    put(project / ".agents/skills/tdd/SKILL.md", "---\nname: tdd\ndescription: Tests first.\n---\n")
    link(project / ".claude" / "skills" / "tdd", "../../.agents/skills/tdd")
    own = put(
        tmp_path / "dotfiles" / "SKILL.md", "---\nname: own\ndescription: Mine.\n---\nMy way."
    )
    link(home / ".agents" / "skills" / "own", own.parent)
    link(home / ".claude" / "skills" / "filed" / "SKILL.md", put(own.parent / "filed.md", "Filed."))

    provider = FakeProvider([reply("done")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="/skill:own"))
        await owner.next(RunEnded)
        asked = provider.requests[-1]
    assert "Tests run with make check." in asked.system
    assert "- tdd: Tests first." in asked.system
    assert "- filed:" in asked.system
    assert "My way." in str(asked.messages[-1])


@pytest.mark.parametrize("name", ["AGENTS.md", "CLAUDE.md", ".plural/memory.md"])
@pytest.mark.parametrize(
    "what",
    ["cp1251", "utf-16", "folder", "ring", "binary", pytest.param("closed", marks=unix_only)],
)
async def test_a_file_that_is_no_plain_text_keeps_no_session_from_starting(
    tmp_path: Path, home: Path, name: str, what: str
) -> None:
    path = tmp_path / "ws" / name
    path.parent.mkdir(parents=True)
    if what == "folder":
        path.mkdir()
    elif what == "ring":
        path.symlink_to(path.name)
    elif what == "binary":
        path.write_bytes(bytes(range(32)) * 40)
    else:
        path.write_bytes("- Тесты run with make\n".encode("utf-8" if what == "closed" else what))
    if what == "closed":
        path.chmod(0)

    provider = FakeProvider([reply("ok")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="hi"))
        await owner.next(RunEnded)
        system = provider.requests[-1].system
    assert ("run with make" in system) == (what in {"cp1251", "utf-16"})


async def test_a_skill_loads_wherever_the_project_stands(tmp_path: Path, home: Path) -> None:
    """A session's own worktree and an organization's skills are kept in Plural's folder, which is
    closed to the file tools."""
    # `running_session` opens `<folder>/ws`.
    state = tmp_path / ".plural"
    skill = state / "ws" / ".agents" / "skills" / "ship"
    put(skill / "SKILL.md", "---\nname: ship\ndescription: How we ship.\n---\nRead steps.md.")
    put(skill / "steps.md", "One. Two.")
    put(skill / ".env", KEY)
    calls = (
        ToolCallRequest(id="c1", name="skill", args={"name": "ship", "file": file})
        for file in ("SKILL.md", "steps.md", ".env")
    )
    loads = ((ToolCallReady(call=call), Stop(reason="tool_use")) for call in calls)
    provider = FakeProvider([*loads, reply("done")])
    async with running_session(state, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="ship it"))
        await owner.next(RunEnded)
    first, second, third = (str(request.messages[-1]) for request in provider.requests[1:4])
    assert "Read steps.md." in first
    assert "One. Two." in second
    assert "looks like a secret file" in third
    assert KEY not in third
