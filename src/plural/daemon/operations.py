"""What the daemon does with sessions and rooms, whoever asks: the web page on this computer
(`daemon/app.py`) or a paired device (`daemon/remote/`). Who may ask for what is decided there."""

import asyncio
import json
import os
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any, cast

from pydantic import ValidationError

from plural.agent_setup import AgentSetup, AgentSetupError, Choice
from plural.client.reconnect import JoinLink
from plural.daemon import worktrees
from plural.daemon.rooms import Room, RoomError, Rooms
from plural.daemon.worktrees import Worktree, WorktreeError
from plural.host.control import AgentConfig
from plural.host.hub import HubClient, HubRefused, HubUnreachable, unlist_room
from plural.host.system import UlidGenerator
from plural.protocol.hub import RoomVisibility, TeamTask
from plural.security.private import owner_only
from plural.security.secrets import Redactor
from plural.storage.imports import Foreign, find_one, imported, write_session
from plural.storage.imports import find as find_foreign
from plural.storage.running import running_rooms
from plural.storage.session_lock import SessionBusy
from plural.storage.sessions import (
    ROOM_ID,
    UNTITLED,
    check_free,
    delete_session,
    hub_channel,
    list_sessions,
    read_session,
    session_path,
)
from plural.storage.workspace_files import NotShown, read_in, write_in

MAX_SESSIONS_LISTED = 50
# How much of a session's first prompt a list says beside its title.
ASKED_SHOWN = 400
# The agent each room last ran on, so a session continued later comes back with it. No keys.
ROOM_AGENTS = "room_agents.json"
# Names the folder a session works in for whoever asked, without saying its path.
Project = Callable[[Path], dict[str, str]]
# Starts the room of a task that was taken, off the relay until asked or on it.
TaskStarter = Callable[[bool], Awaitable[dict[str, object]]]


class Problem(Exception):
    def __init__(self, status: int, code: str, message: str, **extra: object) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.extra = extra


class Operations:
    def __init__(
        self, state_dir: Path, rooms: Rooms, agent: AgentSetup, hub: HubClient | None = None
    ) -> None:
        self._state = state_dir
        # This computer's way to the hub, to take a deleted session off its channel.
        self._hub = hub
        # Where other agents keep their sessions; a test points it elsewhere.
        self.home = Path.home()
        self.rooms = rooms
        self.agent = agent
        # Foreign sessions being imported now, by id: a second click waits for the first.
        self._importing: dict[str, asyncio.Future[tuple[dict[str, object], bool]]] = {}

    async def running(self, *, project: Project | None = None) -> list[dict[str, object]]:
        """Every room a host on this computer serves: the daemon's, and those started in a
        terminal or another app, which announce themselves (`storage/running.py`). With
        `project`, each says which folder it works in, as `project` names it."""
        # The daemon's rooms belong to the event loop: read here, and only the files in a thread.
        mine = self.rooms.listing()
        known = {item["room"] for item in mine}
        if project is not None:
            for item in mine:
                room = self.rooms.running(str(item["room"]))
                if room is not None:
                    item.update(await self._placed(str(room.folder), project))
        for entry in await asyncio.to_thread(running_rooms, self._state):
            if entry.room in known:
                continue
            mine.append(
                {
                    "room": entry.room,
                    "guest_link": entry.guest_link,
                    "host_link": entry.host_link,
                    "local_link": entry.local_link,
                    "folder": Path(entry.workspace).name,
                    "title": None,
                    "agent": "",
                    "external": True,
                    **({} if project is None else await self._placed(entry.workspace, project)),
                }
            )
        return mine

    async def _placed(self, workspace: str, project: Project) -> dict[str, object]:
        """Where a session works, for a list: its folder, and for one in a worktree the
        repository it was cut from, so it is listed with that repository's other sessions."""
        return {
            "project": project(Path(workspace)),
            **await self._cut_from(workspace, project),
        }

    async def _cut_from(self, workspace: str, project: Project) -> dict[str, object]:
        worktree = await asyncio.to_thread(worktrees.of, self._state, workspace)
        if worktree is None:
            return {}
        return {
            "worktree": {
                "branch": worktree.branch,
                "base": worktree.base,
                "repo": project(worktree.project),
                **({"task": worktree.task} if worktree.task else {}),
            }
        }

    async def workspace_of(self, room: str) -> str | None:
        """The folder a running or saved room works in."""
        running = self.rooms.running(room)
        if running is not None:
            return str(running.folder)
        return await asyncio.to_thread(self._saved_workspace, room)

    async def project_of(self, room: str) -> Path | None:
        """The project a running or saved room belongs to, also when it works in a worktree."""
        workspace = await self.workspace_of(room)
        if workspace is None:
            return None
        return await asyncio.to_thread(worktrees.project_of, self._state, workspace)

    def _saved_workspace(self, room: str) -> str | None:
        for entry in running_rooms(self._state):
            if entry.room == room:
                return entry.workspace
        if ROOM_ID.fullmatch(room) is None:
            return None
        info = read_session(session_path(self._state, room))
        return None if info is None else info.workspace

    async def workspace_file(self, room: str, path: str) -> dict[str, object]:
        """A text file of the folder a session works in, or elsewhere on this computer, to show
        its host beside the chat."""
        workspace = await self.workspace_of(room)
        if workspace is None:
            raise Problem(404, "no_session", "this computer has no such session")
        try:
            shown = await asyncio.to_thread(read_in, Path(workspace), path)
        except NotShown as refused:
            raise _not_shown(refused) from None
        except OSError:
            raise Problem(404, "no_file", "the file could not be read") from None
        return {
            "path": shown.path,
            "text": shown.text,
            "truncated": shown.truncated,
            "version": shown.version,
        }

    async def save_workspace_file(
        self, room: str, path: str, text: str, version: str
    ) -> dict[str, object]:
        """What the host made of a file `workspace_file` showed, unless it changed since."""
        workspace = await self.workspace_of(room)
        if workspace is None:
            raise Problem(404, "no_session", "this computer has no such session")
        try:
            saved = await asyncio.to_thread(write_in, Path(workspace), path, text, version)
        except NotShown as refused:
            raise _not_shown(refused) from None
        except OSError:
            raise Problem(409, "not_written", "the file could not be written") from None
        return {"version": saved}

    async def sessions(
        self,
        *,
        only: Callable[[Path], bool] | None = None,
        project: Project | None = None,
        detail: bool = False,
    ) -> list[dict[str, object]]:
        """The saved sessions, newest first; with `only`, those whose project passes. With
        `project`, each whose folder is still there says which one, as `project` names it. With
        `detail`, each also says where it worked, when it began and what it was forked from: for
        the person at this computer, not for a page or a paired device."""
        running = {item["room"] for item in await self.running()}
        found = await asyncio.to_thread(self._sessions_view, running, only, detail)
        if project is not None:
            # Naming a folder may change what the namer holds: done here, on the event loop.
            for row, workspace in found:
                if workspace is not None:
                    # A worktree that is gone still says which project its session belongs to.
                    place = self._placed if row["available"] else self._cut_from
                    row.update(await place(workspace, project))
        return [row for row, _ in found]

    def _sessions_view(
        self, running: set[object], only: Callable[[Path], bool] | None, detail: bool
    ) -> list[tuple[dict[str, object], str | None]]:
        found = [
            info
            for info in list_sessions(self._state)
            if only is None
            or (
                info.workspace is not None
                and only(worktrees.project_of(self._state, info.workspace))
            )
        ]
        return [
            (
                {
                    "room": info.room,
                    "title": info.title,
                    # For the hover: the title is a short name, or this cut.
                    "asked": info.asked[:ASKED_SHOWN],
                    "folder": Path(info.workspace).name if info.workspace else None,
                    "available": _existing_folder(info.workspace) is not None,
                    "prompts": info.prompts,
                    "people": info.people,
                    "updated_at": info.updated_at.isoformat(),
                    "running": info.room in running,
                    "shared": info.shared,
                    "organization": info.organization,
                    "local": info.local,
                    **(
                        {
                            "workspace": info.workspace,
                            "host_name": info.host_name,
                            "created_at": info.created_at.isoformat(),
                            "forked_from": info.forked_from,
                            "forked_before": info.forked_before,
                        }
                        if detail
                        else {}
                    ),
                },
                info.workspace,
            )
            for info in found[:MAX_SESSIONS_LISTED]
        ]

    async def start(
        self,
        folder: Path,
        title: str | None,
        *,
        name: str,
        choice: Choice,
        relay_on_request: bool = False,
        local: bool = False,
        channel: str | None = None,
        audience: RoomVisibility | None = None,
        organization: str | None = None,
        worktree: bool = False,
        made: Worktree | None = None,
    ) -> dict[str, object]:
        """A new room, on the relay, or off it until asked with `relay_on_request`. A `local`
        room stays on this computer and has none. With `worktree` it works in a git worktree
        of its own, on a branch cut from what the folder's repository has checked out; one that
        was `made` for it already goes away again when the room does not start."""
        try:
            config = self.agent_config(choice)
            if worktree:
                made = await worktrees.create(self._state, folder)
            if made is not None:
                folder = made.workspace
            room = await self.rooms.start(
                folder,
                (title or "").strip()[:80] or None,
                name=name,
                agent=config,
                relay_on_request=relay_on_request,
                local=local,
                channel=channel,
                audience=audience,
                organization=organization,
                notes_in=None if made is None else made.project,
            )
        except BaseException as error:
            if made is not None:
                await worktrees.undo(self._state, made)
            if isinstance(error, RoomError | WorktreeError):
                raise Problem(409, error.code, str(error)) from error
            raise
        self._remember_room_agent(room.room, choice)
        return room.public()

    async def start_task(
        self, folder: Path, task: TeamTask, base: str | None, *, name: str, choice: Choice
    ) -> TaskStarter:
        """Everything a task needs before it is taken: an agent that can run, and the clone with
        the base as the remote has it now. The answer starts its room, once the hub gave it."""
        if task.repo is None:
            raise Problem(409, "no_repository", "say first which repository this task is about")
        self.agent_config(choice)
        try:
            start = await worktrees.start_of_task(
                folder,
                task.repo,
                base,
                number=task.number,
                title=task.title,
                pushed=task.branch,
            )
        except WorktreeError as error:
            raise Problem(409, error.code, str(error)) from error

        async def begin(relay_on_request: bool) -> dict[str, object]:
            try:
                made = await worktrees.create_for_task(self._state, start, task.id)
            except WorktreeError as error:
                raise Problem(409, error.code, str(error)) from error
            room = await self.start(
                made.workspace,
                task.title,
                name=name,
                choice=choice,
                relay_on_request=relay_on_request,
                organization=task.organization_id,
                made=made,
            )
            branch = {
                "branch": start.sent_as or start.branch,
                "base": start.base,
                "continued": start.continued,
            }
            return {**room, **branch}

        return begin

    async def take_over(self, folder: Path, link: str, *, name: str) -> dict[str, object]:
        """Start a host here that takes over a room whose host was offered to this person, with
        their own link to it (ADR 0019). The agent works in `folder`."""
        try:
            parsed = JoinLink.parse(link)
        except ValueError as error:
            raise Problem(400, "bad_link", str(error)) from error
        if parsed.token is None or ROOM_ID.fullmatch(parsed.room) is None:
            raise Problem(400, "bad_link", "that is not your own link to a room")
        config = self.agent_config(self.agent.current())
        try:
            room = await self.rooms.start(folder, None, name=name, agent=config, takeover=link)
        except RoomError as error:
            raise Problem(409, error.code, str(error)) from error
        return room.public()

    async def resume(
        self,
        room: str,
        *,
        name: str,
        here: bool,
        channel: str | None = None,
        audience: RoomVisibility | None = None,
        organization: str | None = None,
        relay_on_request: bool = False,
    ) -> tuple[dict[str, object], bool]:
        """Continue a saved session: the same history, in the folder it worked in. The flag says
        whether a host had to be started: one that already serves it is handed back instead.
        `channel` shares it there, with `audience`; a host already running cannot be told, so it
        is refused. `organization` lists a private one under it, as for a new room.
        A session kept to this computer comes back the same way, and only for an app `here`."""
        if ROOM_ID.fullmatch(room) is None:
            raise Problem(400, "bad_session", "that is not a session id")
        for item in await self.running():
            if item["room"] == room:
                if channel is not None or organization is not None:
                    raise Problem(409, "room_running", "stop the session before sharing it")
                return item, False
        info = await asyncio.to_thread(read_session, session_path(self._state, room))
        if info is None:
            raise Problem(404, "no_session", "this computer has no such session")
        if info.local and (not here or channel is not None):
            raise Problem(403, "local_only", "this session is kept to the computer itself")
        folder = await asyncio.to_thread(_existing_folder, info.workspace)
        if folder is None:
            raise Problem(409, "folder_missing", "the folder of this session is gone")
        worktree = await asyncio.to_thread(worktrees.of, self._state, folder)
        own = self._room_config(room)
        # The channel lists the room by the title a person gave it; any other name the host finds
        # itself, so it does not become one that was chosen.
        title = info.title[:80] if channel and info.titled else None

        async def start(config: AgentConfig) -> Room:
            return await self.rooms.start(
                folder,
                title,
                name=name,
                agent=config,
                relay_on_request=relay_on_request,
                local=info.local,
                resume=room,
                channel=channel,
                audience=audience,
                organization=organization,
                notes_in=None if worktree is None else worktree.project,
            )

        try:
            try:
                started = await start(own or self.agent_config(self.agent.current()))
            except RoomError as error:
                # The room's own agent no longer starts (its app was removed, signed out): the
                # session still opens, on this computer's agent.
                if own is None or error.code != "agent_failed":
                    raise
                started = await start(self.agent_config(self.agent.current()))
        except RoomError as error:
            raise Problem(409, error.code, str(error)) from error
        return started.public(), True

    async def set_agent(self, room: str, choice: Choice, *, as_default: bool) -> str:
        """The room's agent; `as_default` makes it this computer's too, which only the apps on
        and at it decide: a paired device changes a room, never the computer's settings."""
        config = self.agent_config(choice)
        try:
            label = await self.rooms.set_agent(room, config)
        except RoomError as error:
            raise Problem(409, error.code, str(error)) from error
        if label is None:
            raise Problem(404, "no_room", "no such room")
        # The room comes back with it when continued; a new session starts with it too.
        self._remember_room_agent(room, choice)
        if as_default:
            self.agent.use(choice)
        return label

    async def set_relay(self, room: str, *, on: bool) -> dict[str, object]:
        """Open a running room to other computers through the relay, or close it."""
        try:
            switched = await self.rooms.set_relay(room, on=on)
        except RoomError as error:
            raise Problem(409, error.code, str(error)) from error
        if switched is None:
            raise Problem(404, "no_room", "no such room")
        return switched.public()

    async def stop(self, room: str) -> None:
        if not await self.rooms.stop(room):
            raise Problem(404, "no_room", "no such room")

    async def imports(
        self,
        *,
        project: Callable[[Path], dict[str, str]],
        folder: Path | None = None,
        session: str | None = None,
    ) -> list[dict[str, object]]:
        """Other agents' sessions on this computer (Claude Code, Codex, pi), newest first, each
        with the Plural session it was already continued in, if one was. With `folder`, all of
        those that worked in it. With `session`, that one, also where the list leaves it out:
        it is old, or worked in the home folder."""

        def look() -> list[Foreign]:
            if session is None:
                return find_foreign(self.home, folder)
            one = find_one(self.home, session)
            return [] if one is None else [one]

        found, done = await asyncio.gather(
            asyncio.to_thread(look),
            asyncio.to_thread(imported, self._state),
        )
        rows: list[dict[str, object]] = []
        for item in found:
            folder = await asyncio.to_thread(_existing_folder, item.workspace)
            if folder is None:
                continue
            rows.append(
                {
                    "id": item.id,
                    "source": item.source,
                    "title": item.title,
                    "folder": folder.name,
                    "project": project(folder),
                    "updated_at": item.updated_at.isoformat(),
                    "room": done.get(item.id),
                }
            )
        return rows

    async def open_import(
        self,
        foreign: str,
        *,
        name: str,
        channel: str | None = None,
        audience: RoomVisibility | None = None,
        organization: str | None = None,
        relay_on_request: bool = False,
    ) -> tuple[dict[str, object], bool]:
        """Continue another agent's session in Plural: made into a Plural session the first time,
        then resumed like any other. A second call for one session while the first is under way
        is handed the first's room, so two clicks make one session and one host."""
        pending = self._importing.get(foreign)
        if pending is not None:
            room, _ = await asyncio.shield(pending)
            return room, False
        task = asyncio.ensure_future(
            self._open_import(
                foreign,
                name=name,
                channel=channel,
                audience=audience,
                organization=organization,
                relay_on_request=relay_on_request,
            )
        )
        self._importing[foreign] = task
        try:
            return await asyncio.shield(task)
        finally:
            if task.done():
                self._importing.pop(foreign, None)
            else:
                task.add_done_callback(lambda _: self._importing.pop(foreign, None))

    async def _open_import(
        self,
        foreign: str,
        *,
        name: str,
        channel: str | None,
        audience: RoomVisibility | None,
        organization: str | None,
        relay_on_request: bool,
    ) -> tuple[dict[str, object], bool]:
        done = await asyncio.to_thread(imported, self._state)
        room = done.get(foreign)
        if room is None:
            item = await asyncio.to_thread(find_one, self.home, foreign)
            if item is None:
                raise Problem(404, "no_session", "this computer has no such session")
            if await asyncio.to_thread(_existing_folder, item.workspace) is None:
                raise Problem(409, "folder_missing", "the folder of this session is gone")
            room = UlidGenerator().new("r_")
            keys = Redactor.from_environment(os.environ, extra=self.agent.store.keys().values())
            await write_session(
                self._state, item, room, host_name=name, now=datetime.now(UTC), redactor=keys
            )
        # Imports are asked for only by an app on this computer.
        return await self.resume(
            room,
            name=name,
            here=True,
            channel=channel,
            audience=audience,
            organization=organization,
            relay_on_request=relay_on_request,
        )

    async def delete_session(self, room: str) -> None:
        """Removes a saved session from this computer, ending it first when this daemon hosts it.
        A session that has no history left is already gone: that is not a failure."""
        if ROOM_ID.fullmatch(room) is None:
            raise Problem(400, "bad_session", "that is not a session id")
        worktree = await asyncio.to_thread(worktrees.of, self._state, await self.workspace_of(room))
        await self.rooms.stop(room)
        # A host elsewhere on this computer still serves it: the channel keeps showing it.
        await self._check_free(room)
        await self._unlist(room)
        try:
            await asyncio.to_thread(delete_session, self._state, room)
        except SessionBusy as error:
            raise _busy() from error
        self._remember_room_agent(room, None)
        if worktree is not None:
            # Work that is not merged stays where it is, on its branch: only the chat was deleted.
            await worktrees.retire(self._state, worktree)

    async def _check_free(self, room: str) -> None:
        try:
            await asyncio.to_thread(check_free, self._state, room)
        except SessionBusy as error:
            raise _busy() from error

    async def task_worktree(self, room: str) -> Worktree:
        """The worktree of a session that was started for a task of a team."""
        worktree = await self._worktree(room)
        if not worktree.task:
            raise Problem(409, "no_task", "this session was not started for a task of the team")
        return worktree

    async def _worktree(self, room: str) -> Worktree:
        worktree = await asyncio.to_thread(worktrees.of, self._state, await self.workspace_of(room))
        if worktree is None or worktree.discarded:
            raise Problem(404, "no_worktree", "this session does not work in a worktree")
        return worktree

    async def worktree(self, room: str) -> dict[str, object]:
        """How far the session's worktree is from the branch it was cut from."""
        worktree = await self._worktree(room)
        standing = await worktrees.standing(worktree)
        return {
            "branch": worktree.branch,
            "base": worktree.base,
            # For git to look up, where the name alone could be another branch.
            "base_ref": worktree.base_ref,
            "ahead": standing.ahead,
            "dirty": standing.dirty,
            "gone": standing.gone,
            # Said only when so: an app from before it reads the rest as it always did.
            **({"unknown": True} if standing.unknown else {}),
            **({"task": worktree.task, "sent": standing.sent} if worktree.task else {}),
        }

    async def merge_worktree(self, room: str) -> dict[str, object]:
        """The session's work goes into the branch it was cut from; the session goes on."""
        worktree = await self._worktree(room)
        info = await asyncio.to_thread(read_session, session_path(self._state, room))
        try:
            # A session nobody has prompted has no words of its own to name the commit with.
            named = info is not None and info.title != UNTITLED
            merged = await worktrees.merge(worktree, info.title if info and named else "")
        except WorktreeError as error:
            raise Problem(409, error.code, str(error)) from error
        return {"merged": merged, "base": worktree.base}

    async def discard_worktree(self, room: str) -> None:
        """The session's work is thrown away with its worktree and branch, and its host stopped:
        it has no folder to work in any more. The chat stays until the session is deleted."""
        worktree = await self._worktree(room)
        working = await asyncio.to_thread(worktrees.sessions_in, self._state, worktree)
        for other, title in working.items():
            if other != room:
                raise Problem(
                    409,
                    "worktree_shared",
                    f"another session works in this worktree too: {title or other}."
                    " Delete that one first",
                )
        await self.rooms.stop(room)
        await self._check_free(room)
        try:
            await worktrees.discard(self._state, worktree)
        except WorktreeError as error:
            raise Problem(409, error.code, str(error)) from error

    async def _unlist(self, room: str) -> None:
        """A shared session leaves its channel before its history goes: deleted for everyone.
        When the hub cannot take it off, the session is kept, so deleting it again can."""
        channel = await asyncio.to_thread(hub_channel, self._state, room)
        if channel is None or self._hub is None:
            return
        try:
            await unlist_room(self._hub, channel, room)
        except HubRefused as error:
            raise Problem(
                error.status, error.code, f"your team still sees this session: {error}"
            ) from error
        except HubUnreachable as error:
            raise Problem(
                502, "hub_unreachable", "the hub did not answer, so your team still sees it"
            ) from error

    def agent_config(self, choice: Choice) -> AgentConfig:
        try:
            return self.agent.config(choice)
        except AgentSetupError as error:
            raise Problem(409, "agent_not_ready", str(error)) from error

    def _room_config(self, room: str) -> AgentConfig | None:
        """The agent the room last ran on, or None when it had none saved or that one cannot be
        set up any more (its key was removed)."""
        saved = self._room_agents().get(room)
        if saved is None:
            return None
        try:
            return self.agent.config(_room_choice(saved))
        except (AgentSetupError, ValidationError):
            return None

    def _room_agents(self) -> dict[str, Any]:
        try:
            raw = json.loads((self._state / ROOM_AGENTS).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return cast(dict[str, Any], raw) if isinstance(raw, dict) else {}

    def _remember_room_agent(self, room: str, choice: Choice | None) -> None:
        """Best effort: a room runs on its agent whether or not this could be written."""
        rooms = self._room_agents()
        if choice is None:
            if rooms.pop(room, None) is None:
                return
        else:
            rooms[room] = choice.stored()
        path = self._state / ROOM_AGENTS
        temporary: str | None = None
        try:
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as file:
                temporary = file.name
                owner_only(file.fileno())
                json.dump(rooms, file, indent=2)
            os.replace(temporary, path)
            temporary = None
        except OSError:
            return
        finally:
            if temporary is not None and os.path.exists(temporary):
                os.unlink(temporary)


def _busy() -> Problem:
    return Problem(
        409, "session_busy", "a host on this computer still serves it: stop that host first"
    )


def _not_shown(refused: NotShown) -> Problem:
    status = {"no_file": 404, "several_files": 409, "file_changed": 409, "protected": 403}
    extra: dict[str, Any] = {"matches": list(refused.matches)} if refused.matches else {}
    if refused.path is not None:
        extra["path"] = refused.path
    return Problem(status.get(refused.code, 400), refused.code, str(refused), **extra)


def _room_choice(raw: object) -> Choice:
    return Choice.model_validate(raw)


def _existing_folder(workspace: str | None) -> Path | None:
    folder = Path(workspace) if workspace else None
    return folder if folder is not None and folder.is_dir() else None
