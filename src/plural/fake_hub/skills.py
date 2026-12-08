# pyright: reportPrivateUsage=false
# The skills half of the fake hub, kept in its own file like the chat, the context and the
# connectors: it uses the hub's helpers (identity, members, channels, rooms).
"""Team skills on the fake hub (ADR 0031): SKILL.md files an organization, a channel or a room
keeps for its agents. Kept in memory."""

from typing import TYPE_CHECKING, Any

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from plural.protocol.hub import (
    Channel,
    OrgMember,
    OrgRole,
    RoomEntry,
    RoomSkills,
    SkillLevel,
    TeamSkill,
    TeamSkillCreate,
    TeamSkillPage,
    TeamSkillUpdate,
)

if TYPE_CHECKING:
    from plural.fake_hub.app import FakeHub

_ORDER = {SkillLevel.ORGANIZATION: 0, SkillLevel.CHANNEL: 1, SkillLevel.ROOM: 2}


def _admin(member: OrgMember) -> bool:
    return member.role in (OrgRole.OWNER, OrgRole.ADMIN)


class Skills:
    def __init__(self, hub: "FakeHub") -> None:
        self.hub = hub
        self.skills: dict[str, TeamSkill] = {}
        # room id -> the inherited skills its owner turned off
        self.off: dict[str, set[str]] = {}

    def _error(self, status: int, code: str, message: str) -> Exception:
        from plural.fake_hub.app import FakeHubError

        return FakeHubError(status, code, message)

    def _at(
        self, level: SkillLevel, organization: str, channel: str | None, room: str | None
    ) -> list[TeamSkill]:
        return sorted(
            (
                s
                for s in self.skills.values()
                if s.organization_id == organization
                and s.level == level
                and s.channel_id == channel
                and s.room_id == room
            ),
            key=lambda s: s.name,
        )

    def _may_channel(self, channel: Channel, member: OrgMember, account: str) -> bool:
        return _admin(member) or channel.created_by == account

    def _may(self, skill: TeamSkill, account: str) -> bool:
        member = self.hub._member(skill.organization_id, account)
        if skill.level == SkillLevel.ORGANIZATION:
            return _admin(member)
        channel = self.hub.channels[skill.channel_id or ""]
        if skill.level == SkillLevel.CHANNEL:
            return self._may_channel(channel, member, account)
        room = self.hub.rooms.get(skill.room_id or "")
        return room is not None and room.owner_account_id == account

    def _add(
        self,
        asked: TeamSkillCreate,
        account: str,
        level: SkillLevel,
        organization: str,
        channel: str | None = None,
        room: str | None = None,
    ) -> Response:
        if any(s.name == asked.name for s in self._at(level, organization, channel, room)):
            raise self._error(409, "name_taken", "a skill here already has that name")
        now = self.hub.clock()
        skill = TeamSkill(
            id=self.hub._id("skill"),
            organization_id=organization,
            level=level,
            channel_id=channel,
            room_id=room,
            name=asked.name,
            description=asked.description,
            body=asked.body,
            created_by=account,
            created_at=now,
            updated_at=now,
        )
        self.skills[skill.id] = skill
        return self.hub._json(skill, 201)

    def _room(self, request: Request, account: str) -> tuple[Channel, Any]:
        channel_id = str(request.path_params["channel"])
        channel, _ = self.hub._channel(channel_id, account)
        room = self.hub._room_for(channel_id, str(request.path_params["room"]), account)
        if self.hub._entry(room, account) not in (RoomEntry.OWNER, RoomEntry.ALLOWED):
            raise self._error(
                403, "not_allowed", "the room is private: ask its owner to let you in"
            )
        return channel, room

    def resolved(self, channel: Channel, room_id: str) -> RoomSkills:
        org = channel.organization_id
        off = self.off.get(room_id, set())
        chosen: dict[str, TeamSkill] = {}
        turned_off: list[TeamSkill] = []
        for skill in [
            *self._at(SkillLevel.ORGANIZATION, org, None, None),
            *self._at(SkillLevel.CHANNEL, org, channel.id, None),
            *self._at(SkillLevel.ROOM, org, channel.id, room_id),
        ]:
            if skill.id in off:
                turned_off.append(skill)
                continue
            # A lower level replaces a higher one of the same name.
            chosen[skill.name] = skill
        skills = sorted(chosen.values(), key=lambda s: (_ORDER[s.level], s.name))
        return RoomSkills(room_id=room_id, skills=tuple(skills), off=tuple(turned_off))

    def forget_organization(self, organization_id: str) -> None:
        for skill_id in [
            s.id for s in self.skills.values() if s.organization_id == organization_id
        ]:
            del self.skills[skill_id]

    def forget_room(self, room_id: str) -> None:
        for skill_id in [s.id for s in self.skills.values() if s.room_id == room_id]:
            del self.skills[skill_id]
        self.off.pop(room_id, None)

    # -- routes ----------------------------------------------------------------------------------

    async def org_skills(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization = str(request.path_params["organization"])
        self.hub._member(organization, account)
        items = self._at(SkillLevel.ORGANIZATION, organization, None, None)
        return self.hub._json(TeamSkillPage(items=tuple(items)))

    async def add_org_skill(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization = str(request.path_params["organization"])
        if not _admin(self.hub._member(organization, account)):
            raise self._error(
                403, "forbidden", "only owners and admins add the organization's skills"
            )
        asked = await self.hub._body(request, TeamSkillCreate)
        return self._add(asked, account, SkillLevel.ORGANIZATION, organization)

    async def channel_skills(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        items = self._at(SkillLevel.CHANNEL, channel.organization_id, channel.id, None)
        return self.hub._json(TeamSkillPage(items=tuple(items)))

    async def add_channel_skill(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, member = self.hub._channel(str(request.path_params["channel"]), account)
        if not self._may_channel(channel, member, account):
            raise self._error(
                403, "forbidden", "only the channel's creator or an admin adds its skills"
            )
        if channel.archived_at is not None:
            raise self._error(409, "channel_archived", "an archived channel is read-only")
        asked = await self.hub._body(request, TeamSkillCreate)
        return self._add(asked, account, SkillLevel.CHANNEL, channel.organization_id, channel.id)

    async def room_skills(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, room = self._room(request, account)
        return self.hub._json(self.resolved(channel, room.id))

    async def add_room_skill(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, room = self._room(request, account)
        if room.owner_account_id != account:
            raise self._error(403, "forbidden", "only the room's owner adds its skills")
        asked = await self.hub._body(request, TeamSkillCreate)
        return self._add(
            asked, account, SkillLevel.ROOM, channel.organization_id, channel.id, room.id
        )

    async def _switch(self, request: Request, *, on: bool) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, room = self._room(request, account)
        if room.owner_account_id != account:
            raise self._error(403, "forbidden", "only the room's owner turns its skills off")
        skill = self.skills.get(str(request.path_params["skill"]))
        inherited = skill is not None and (
            (
                skill.level == SkillLevel.ORGANIZATION
                and skill.organization_id == channel.organization_id
            )
            or (skill.level == SkillLevel.CHANNEL and skill.channel_id == channel.id)
        )
        if skill is None or not inherited:
            raise self._error(404, "not_found", "the room inherits no such skill")
        off = self.off.setdefault(room.id, set())
        if on:
            off.discard(skill.id)
        else:
            off.add(skill.id)
        return self.hub._json(self.resolved(channel, room.id))

    async def turn_off(self, request: Request) -> Response:
        return await self._switch(request, on=False)

    async def turn_on(self, request: Request) -> Response:
        return await self._switch(request, on=True)

    async def update_skill(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        skill = self.skills.get(str(request.path_params["skill"]))
        if skill is None:
            raise self._error(404, "not_found", "skill not found")
        if not self._may(skill, account):
            raise self._error(403, "forbidden", "you may not change this skill")
        asked = await self.hub._body(request, TeamSkillUpdate)
        changed = skill.model_copy(
            update={**asked.model_dump(exclude_none=True), "updated_at": self.hub.clock()}
        )
        self.skills[skill.id] = changed
        return self.hub._json(changed)

    async def remove_skill(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        skill = self.skills.get(str(request.path_params["skill"]))
        if skill is None:
            raise self._error(404, "not_found", "skill not found")
        if not self._may(skill, account):
            raise self._error(403, "forbidden", "you may not remove this skill")
        del self.skills[skill.id]
        for off in self.off.values():
            off.discard(skill.id)
        return Response(status_code=204)

    def routes(self) -> list[Route]:
        room = "/v1/channels/{channel}/rooms/{room}"
        return [
            Route("/v1/orgs/{organization}/skills", self.org_skills, methods=["GET"]),
            Route("/v1/orgs/{organization}/skills", self.add_org_skill, methods=["POST"]),
            Route("/v1/channels/{channel}/skills", self.channel_skills, methods=["GET"]),
            Route("/v1/channels/{channel}/skills", self.add_channel_skill, methods=["POST"]),
            Route(f"{room}/skills", self.room_skills, methods=["GET"]),
            Route(f"{room}/skills", self.add_room_skill, methods=["POST"]),
            Route(f"{room}/skills-off/{{skill}}", self.turn_off, methods=["PUT"]),
            Route(f"{room}/skills-off/{{skill}}", self.turn_on, methods=["DELETE"]),
            Route("/v1/skills/{skill}", self.update_skill, methods=["PATCH"]),
            Route("/v1/skills/{skill}", self.remove_skill, methods=["DELETE"]),
        ]
