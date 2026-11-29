"""What a paired device may ask of this computer: this list and nothing else (ADR 0020).

A device names projects, never paths, and picks an agent by preset and model. It cannot name a
relay or a server address, which could take a room or a saved key somewhere else, and it cannot
touch keys, installs, sign-ins, the computer's settings or its devices."""

import asyncio
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Final
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, JsonValue, ValidationError

from plural.agent_setup import Choice
from plural.daemon.operations import Operations, Problem
from plural.daemon.remote.store import RemoteState, RemoteStore
from plural.host.team import TeamError

Result = dict[str, object]
LOOPBACK: Final = frozenset({"127.0.0.1", "localhost", "::1"})


class Args(BaseModel):
    # An argument nobody expects is refused rather than ignored.
    model_config = ConfigDict(extra="forbid", frozen=True)


class Nothing(Args):
    pass


class Agent(Args):
    preset: str = Field(max_length=64)
    model: str = Field(default="", max_length=200)


class Start(Args):
    project: str
    title: str | None = Field(default=None, max_length=200)
    agent: Agent | None = None
    team: str | None = None


class InRoom(Args):
    room: str = Field(max_length=64)


class SetAgent(Args):
    room: str = Field(max_length=64)
    agent: Agent


def _usable(state: RemoteState, folder: Path) -> bool:
    return folder.is_dir() and state.allows(folder)


def _local(url: str) -> bool:
    """A relay on this computer: no other device reaches a room on it."""
    return urlsplit(url).hostname in LOOPBACK


def _reachable(room: Result) -> bool:
    """A room started with `--local` is kept to its computer: no other device is told of it."""
    return not _local(str(room["host_link"]))


class RemoteCommands:
    def __init__(self, operations: Operations, store: RemoteStore) -> None:
        self._operations = operations
        self._store = store
        self._table: Final[dict[str, tuple[type[Args], Callable[..., Awaitable[Result]]]]] = {
            "projects.list": (Nothing, self._projects),
            "agents.list": (Nothing, self._agents),
            "teams.list": (Nothing, self._teams),
            "sessions.list": (Nothing, self._sessions),
            "rooms.list": (Nothing, self._rooms),
            "rooms.start": (Start, self._start),
            "rooms.resume": (InRoom, self._resume),
            "rooms.stop": (InRoom, self._stop),
            "rooms.set_agent": (SetAgent, self._set_agent),
        }

    @property
    def names(self) -> frozenset[str]:
        return frozenset(self._table)

    async def run(self, op: str, args: dict[str, JsonValue], *, name: str) -> Result:
        """`name` is who the host of a started room is shown as."""
        found = self._table.get(op)
        if found is None:
            raise Problem(403, "not_allowed", f"{op} cannot be done from another device")
        model, handler = found
        try:
            asked = model.model_validate(args)
        except ValidationError as error:
            raise Problem(400, "bad_request", "the request is not valid") from error
        return await handler(asked, self._store.load(), name)

    async def _projects(self, _: Nothing, state: RemoteState, __: str) -> Result:
        return {"projects": [{"id": item.id, "name": item.name} for item in state.projects]}

    async def _agents(self, _: Nothing, __: RemoteState, ___: str) -> Result:
        catalog = await self._operations.agent.catalog()
        return {
            "current": {"preset": catalog.current.preset, "model": catalog.current.model},
            "presets": [
                {
                    "id": view.id,
                    "label": view.label,
                    "models": list(view.models),
                    "ready": view.readiness.state == "ready",
                    "model": view.saved.model if view.saved else "",
                }
                for view in catalog.presets
            ],
        }

    async def _teams(self, _: Nothing, __: RemoteState, ___: str) -> Result:
        try:
            profiles = self._operations.teams.profiles()
        except TeamError as error:
            raise Problem(409, "teams_damaged", str(error)) from error
        return {"teams": [{"id": p.team_id, "name": p.team_name} for p in profiles]}

    async def _sessions(self, _: Nothing, state: RemoteState, __: str) -> Result:
        found = await self._operations.sessions(only=state.allows)
        return {"sessions": found}

    async def _rooms(self, _: Nothing, state: RemoteState, __: str) -> Result:
        return {
            "rooms": [
                item
                for item in await self._operations.running()
                if _reachable(item) and await self._shared(state, str(item["room"]))
            ]
        }

    async def _start(self, asked: Start, state: RemoteState, name: str) -> Result:
        project = state.project(asked.project)
        folder = None if project is None else Path(project.path)
        # The folder may be gone, or have become a link to somewhere else since it was shared.
        if folder is None or not await asyncio.to_thread(_usable, state, folder):
            raise Problem(400, "unknown_project", "this computer does not share that project")
        relay = self._operations.agent.store.relay() or None
        # A team room goes through the team's relay; this computer's own may be a local one.
        if asked.team is None and relay is not None and _local(relay):
            raise Problem(409, "local_only", "this computer's relay is reachable only from itself")
        return await self._operations.start(
            folder,
            asked.title,
            name=name,
            choice=self._choice(asked.agent),
            team=asked.team,
            relay=relay,
        )

    async def _resume(self, asked: InRoom, state: RemoteState, name: str) -> Result:
        await self._require_shared(state, asked.room)
        room, _ = await self._operations.resume(asked.room, name=name)
        if not _reachable(room):
            raise Problem(409, "local_only", "this session is kept to the computer itself")
        return room

    async def _stop(self, asked: InRoom, state: RemoteState, _: str) -> Result:
        await self._require_shared(state, asked.room)
        await self._operations.stop(asked.room)
        return {}

    async def _set_agent(self, asked: SetAgent, state: RemoteState, _: str) -> Result:
        await self._require_shared(state, asked.room)
        label = await self._operations.set_agent(asked.room, self._choice(asked.agent))
        return {"agent": label}

    async def _shared(self, state: RemoteState, room: str) -> bool:
        folder = await self._operations.workspace_of(room)
        return folder is not None and await asyncio.to_thread(state.allows, folder)

    async def _require_shared(self, state: RemoteState, room: str) -> None:
        if not await self._shared(state, room):
            raise Problem(404, "no_session", "this computer shares no such session")

    def _choice(self, asked: Agent | None) -> Choice:
        """The device's preset and model over what this computer saved for that preset: the
        address and the window are only ever the computer's own."""
        store = self._operations.agent.store
        current = store.current()
        if asked is None:
            return current
        saved = current if current.preset == asked.preset else store.saved(asked.preset)
        base = saved or Choice(preset=asked.preset)
        return base.model_copy(update={"model": asked.model or base.model})
