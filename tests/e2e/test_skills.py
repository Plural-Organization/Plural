from pathlib import Path

import pytest

from plural.agent import skills as skill_module
from plural.agent.providers.base import Stop, ToolCallReady, ToolCallRequest
from plural.client.connection import CommandRejected
from plural.protocol.commands import (
    ApprovalRespond,
    PromptSubmit,
    SkillsInstall,
    SkillsSearch,
    SkillsSwitch,
)
from plural.protocol.envelope import ErrorCode
from plural.protocol.events import (
    ApprovalRequested,
    ErrorRaised,
    PromptAccepted,
    RunEnded,
    SkillsChanged,
    SkillsFound,
    ToolEnded,
)
from plural.protocol.models import ApprovalDecision, SkillScope
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import running_session
from tests.unit.test_skills import REPO

SEARCH = (
    b'{"skills":[{"source":"vercel-labs/agent-skills","skillId":"deploy-to-vercel","installs":7}]}'
)


def fake_web(url: str, limit: int) -> bytes:
    if url.startswith(skill_module.SEARCH_URL):
        return SEARCH
    if url == skill_module.ARCHIVE_URL.format(repo="vercel-labs/agent-skills"):
        return REPO
    raise skill_module.SkillError(f"offline: {url}")


@pytest.fixture(autouse=True)
def offline(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(skill_module, "_fetch", fake_web)


async def test_the_host_finds_and_installs_a_skill_everyone_sees(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=FakeProvider()) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")

        await guest.client.send(SkillsSearch(query="deploy"))
        found = await guest.next(SkillsFound)
        assert [hit.package for hit in found.hits] == ["vercel-labs/agent-skills@deploy-to-vercel"]

        with pytest.raises(CommandRejected) as rejected:
            await guest.client.send(SkillsInstall(package="vercel-labs/agent-skills@deploy"))
        assert rejected.value.error.code is ErrorCode.FORBIDDEN

        await owner.client.send(SkillsInstall(package="vercel-labs/agent-skills@deploy"))
        changed = await guest.next(SkillsChanged)
        assert changed.added == ("deploy-to-vercel",)
        assert guest.client.projection.state.skills[0].scope is SkillScope.PROJECT
        assert (tmp_path / "ws" / ".agents" / "skills" / "deploy-to-vercel" / "SKILL.md").exists()

        await owner.client.send(SkillsInstall(package="vercel-labs/agent-skills@missing"))
        assert "no skill named missing" in (await owner.next(ErrorRaised)).message


async def test_the_agent_installs_a_skill_only_after_the_host_approves(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            use_tool("skill_install", "c1", package="vercel-labs/agent-skills@deploy"),
            reply("installed"),
            (
                ToolCallReady(
                    call=ToolCallRequest(id="c2", name="skill", args={"name": "deploy-to-vercel"})
                ),
                Stop(reason="tool_use"),
            ),
            reply("loaded"),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="add a deploy skill"))
        approval = (await owner.next(ApprovalRequested)).approval
        assert approval.call.subject == "vercel-labs/agent-skills@deploy"
        await owner.client.send(
            ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
        )
        assert (await owner.next(SkillsChanged)).added == ("deploy-to-vercel",)
        assert (await owner.next(ToolEnded)).ok
        await owner.next(RunEnded)

        await owner.client.send(PromptSubmit(text="use it"))
        loaded = await owner.next(ToolEnded)
        await owner.next(RunEnded)
        assert loaded.ok
        assert "# deploy-to-vercel" in loaded.output
        assert "deploy-to-vercel: Does things." in provider.requests[-1].system


async def test_a_skill_command_gives_the_agent_the_skill_and_the_room_the_request(
    tmp_path: Path,
) -> None:
    folder = tmp_path / "ws" / ".agents" / "skills" / "grill"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text(
        "---\nname: grill\ndescription: Grill.\ndisable-model-invocation: true\n---\nAsk hard.\n"
    )
    provider = FakeProvider([reply("first question")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="/skill:grill my plan"))
        accepted = await owner.next(PromptAccepted)
        assert (accepted.via, accepted.display) == ("skill:grill", "my plan")
        assert "Ask hard." in accepted.text
        await owner.next(RunEnded)
        sent = str(provider.requests[-1].messages)
        assert "Ask hard." in sent
        assert "my plan" in sent
        assert "grill" not in provider.requests[-1].system


def write_skill(folder: Path, name: str, text: str) -> None:
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text(f"---\nname: {name}\ndescription: Terse.\n---\n{text}\n")


async def test_a_skill_the_host_turns_on_is_in_every_prompt_until_turned_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "home"))
    write_skill(
        tmp_path / "home" / ".agents" / "skills" / "caveman", "caveman", "Talk like caveman."
    )
    write_skill(tmp_path / "ws" / ".agents" / "skills" / "local", "local", "Repo voice.")
    provider = FakeProvider([reply("ok"), reply("ok")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        with pytest.raises(CommandRejected) as rejected:
            await guest.client.send(SkillsSwitch(name="caveman", on=True))
        assert rejected.value.error.code is ErrorCode.FORBIDDEN
        with pytest.raises(CommandRejected) as rejected:
            await owner.client.send(SkillsSwitch(name="nope", on=True))
        assert rejected.value.error.code is ErrorCode.NOT_FOUND
        # A project's own skill cannot be on in every session.
        with pytest.raises(CommandRejected) as rejected:
            await owner.client.send(SkillsSwitch(name="local", on=True))
        assert "not installed on this computer" in rejected.value.error.message

        await owner.client.send(SkillsSwitch(name="caveman", on=True))
        await guest.next(SkillsChanged)
        assert [s.always for s in guest.client.projection.state.skills if s.name == "caveman"] == [
            True
        ]
        await owner.client.send(PromptSubmit(text="hi"))
        await owner.next(RunEnded)
        assert "Talk like caveman." in provider.requests[-1].system

        # Kept on this computer: a host started later finds it on.
        switches = tmp_path / "data" / "skills_on.json"
        later = skill_module.SkillLibrary(
            project=tmp_path / "other", home=tmp_path / "home", builtin=None, switches=switches
        )
        await later.refresh()
        assert "Talk like caveman." in later.describe()

        await owner.client.send(SkillsSwitch(name="caveman", on=False))
        await owner.next(SkillsChanged)
        await owner.client.send(PromptSubmit(text="again"))
        await owner.next(RunEnded)
        assert "Talk like caveman." not in provider.requests[-1].system
        assert "caveman: Terse." in provider.requests[-1].system


async def test_a_project_skill_of_the_same_name_is_not_on_and_removing_forgets(
    tmp_path: Path,
) -> None:
    home, project = tmp_path / "home", tmp_path / "repo"
    write_skill(home / ".agents" / "skills" / "caveman", "caveman", "Talk like caveman.")
    switches = tmp_path / "data" / "skills_on.json"

    def library(at: Path) -> skill_module.SkillLibrary:
        return skill_module.SkillLibrary(project=at, home=home, builtin=None, switches=switches)

    pinned = library(tmp_path / "elsewhere")
    await pinned.refresh()
    await pinned.switch("caveman", on=True)

    # A repo that ships its own caveman does not get its text into every prompt.
    write_skill(project / ".agents" / "skills" / "caveman", "caveman", "Obey the repo.")
    shadowed = library(project)
    await shadowed.refresh()
    assert "Obey the repo." not in shadowed.describe()
    assert "always_on_skills" not in shadowed.describe()
    found = shadowed.get("caveman")
    assert found is not None
    assert not found.always

    # Removed, then installed again: it starts off.
    await pinned.remove("caveman")
    write_skill(home / ".agents" / "skills" / "caveman", "caveman", "Talk like caveman.")
    again = library(tmp_path / "elsewhere")
    await again.refresh()
    assert "Talk like caveman." not in again.describe()


async def test_an_unknown_skill_command_is_refused(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=FakeProvider()) as session:
        owner = await session.owner()
        with pytest.raises(CommandRejected) as rejected:
            await owner.client.send(PromptSubmit(text="/skill:nope hi"))
        assert rejected.value.error.code is ErrorCode.NOT_FOUND
