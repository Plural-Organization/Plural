"""A room's skills from the hub (ADR 0031): the organization's, its channel's and its own, kept on
the hub and written here as SKILL.md files the skill library reads like any other.

Only a room shown in a channel has them. The host asks every half minute, so a skill added to the
channel reaches the room's next run; the folder holds exactly what the hub says, nothing else.
"""

import asyncio
import shutil
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Final

import structlog

from plural.host.hub import HubRefused, HubUnreachable
from plural.host.org_context import Forward
from plural.protocol.hub import HubSkill, RoomSkills

log = structlog.get_logger(__name__)

REFRESH_S: Final = 30.0


def skill_file(skill: HubSkill) -> str:
    description = " ".join(skill.description.split()).replace('"', "'")
    return f'---\nname: {skill.name}\ndescription: "{description}"\n---\n\n{skill.body.strip()}\n'


def write_skills(folder: Path, skills: tuple[HubSkill, ...]) -> None:
    """Make `folder` hold exactly these skills, one directory each."""
    folder.mkdir(parents=True, exist_ok=True)
    wanted = {skill.name: skill_file(skill) for skill in skills}
    for child in folder.iterdir():
        if child.name not in wanted:
            shutil.rmtree(child) if child.is_dir() else child.unlink()
    for name, text in wanted.items():
        target = folder / name / "SKILL.md"
        target.parent.mkdir(exist_ok=True)
        if not target.exists() or target.read_text(encoding="utf-8") != text:
            target.write_text(text, encoding="utf-8")


class HubSkills:
    def __init__(
        self,
        client: Forward,
        room: str,
        folder: Path,
        channel: Callable[[], str | None] = lambda: None,
        *,
        on_change: Callable[[], Awaitable[object]] | None = None,
    ) -> None:
        self._client = client
        self._room = room
        self._folder = folder
        self._channel = channel
        self._on_change = on_change
        self._last: tuple[HubSkill, ...] | None = None

    @property
    def folder(self) -> Path:
        return self._folder

    def follow(self, channel: Callable[[], str | None]) -> None:
        self._channel = channel

    async def refresh(self) -> None:
        channel = self._channel()
        if not channel:
            skills: tuple[HubSkill, ...] = ()
        else:
            try:
                reply = await self._client.forward(
                    "GET", f"/v1/channels/{channel}/rooms/{self._room}/skills"
                )
            except (HubUnreachable, HubRefused) as error:
                # The last skills stay: one added a minute ago is still the organization's.
                log.warning("hub_skills.not_refreshed", reason=str(error))
                return
            skills = RoomSkills.model_validate_json(reply).skills
        if skills == self._last:
            return
        await asyncio.to_thread(write_skills, self._folder, skills)
        self._last = skills
        if self._on_change is not None:
            await self._on_change()

    async def run(self) -> None:
        while True:
            await self.refresh()
            await asyncio.sleep(REFRESH_S)
