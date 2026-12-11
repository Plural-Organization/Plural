"""A room's skills from the hub on the host (ADR 0031): what the hub says is written as SKILL.md
files, the skill library reads them, and nothing else stays in their folder."""

import asyncio
from datetime import UTC, datetime
from pathlib import Path

import pytest

from plural.agent.skills import SkillError, SkillLibrary
from plural.host.hub import HubUnreachable
from plural.host.hub_skills import HubSkills
from plural.protocol.hub import HubSkill, RoomSkills, SkillLevel

NOW = datetime(2026, 12, 8, tzinfo=UTC)


def skill(name: str, body: str, level: SkillLevel = SkillLevel.CHANNEL) -> HubSkill:
    return HubSkill(
        id=f"skill_{name}",
        organization_id="org_1",
        level=level,
        channel_id="ch_1",
        name=name,
        description=f"How we {name}",
        body=body,
        created_by="a_1",
        created_at=NOW,
        updated_at=NOW,
    )


class FakeHub:
    def __init__(self) -> None:
        self.skills: tuple[HubSkill, ...] = ()
        self.down = False

    async def forward(
        self,
        method: str,
        path: str,
        data: bytes = b"",
        *,
        query: str = "",
        idempotency_key: str | None = None,
        timeout: float | None = None,
    ) -> bytes:
        assert (method, path) == ("GET", "/v1/channels/ch_1/rooms/r_one/skills")
        if self.down:
            raise HubUnreachable("offline")
        return RoomSkills(room_id="r_one", skills=self.skills).model_dump_json().encode()


def test_the_hub_skills_are_written_read_and_kept_in_step(tmp_path: Path) -> None:
    folder = tmp_path / "hub"
    library = SkillLibrary(
        project=tmp_path / "ws", home=tmp_path / "home", builtin=None, hub=folder
    )
    hub = FakeHub()
    changes: list[int] = []

    async def changed() -> None:
        await library.refresh()
        changes.append(1)

    desk = HubSkills(hub, "r_one", folder, lambda: "ch_1", on_change=changed)
    hub.skills = (skill("deploy", "Run make ship."), skill("review", "Two reviewers."))
    asyncio.run(desk.refresh())
    assert [s.name for s in library.skills] == ["deploy", "review"]
    deploy = library.get("deploy")
    assert deploy is not None
    assert deploy.description == "How we deploy"
    assert "Run make ship." in (folder / "deploy" / "SKILL.md").read_text()

    # Nothing new, nothing told; an unreachable hub keeps what there is.
    asyncio.run(desk.refresh())
    hub.down = True
    asyncio.run(desk.refresh())
    assert changes == [1]
    assert [s.name for s in library.skills] == ["deploy", "review"]

    # A skill the hub no longer gives leaves the folder.
    hub.down = False
    hub.skills = (skill("review", "Two reviewers."),)
    asyncio.run(desk.refresh())
    assert [s.name for s in library.skills] == ["review"]
    assert not (folder / "deploy").exists()
    # The organization's skill is turned off in Plural, not removed here.
    with pytest.raises(SkillError, match="organization"):
        asyncio.run(library.remove("review"))


def test_a_project_skill_of_the_same_name_wins(tmp_path: Path) -> None:
    own = tmp_path / "ws" / ".agents" / "skills" / "deploy"
    own.mkdir(parents=True)
    (own / "SKILL.md").write_text("---\nname: deploy\ndescription: ours\n---\nlocal")
    folder = tmp_path / "hub"
    library = SkillLibrary(
        project=tmp_path / "ws", home=tmp_path / "home", builtin=None, hub=folder
    )
    hub = FakeHub()
    hub.skills = (skill("deploy", "team"),)
    asyncio.run(HubSkills(hub, "r_one", folder, lambda: "ch_1").refresh())
    asyncio.run(library.refresh())
    found = library.get("deploy")
    assert found is not None
    assert found.description == "ours"
