import asyncio
import json
import os
import socket
import sys
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import cast
from uuid import uuid4

import structlog

from plural.host.control import AgentConfig
from plural.protocol.hub import RoomVisibility
from plural.security.programs import find

log = structlog.get_logger(__name__)

# A fuse against a runaway, not a quota: an idle host takes about 130 MB. What people share is
# limited by the relay, per account. `MAX_ROOMS` in the app's `state/rooms.ts` says the same.
MAX_ROOMS = 30
READY_TIMEOUT_S = 60.0
# Taking a room over waits for the old host's agent to be idle before the session can be packed.
TAKEOVER_TIMEOUT_S = 15 * 60.0
STOP_TIMEOUT_S = 8.0
CONTROL_TIMEOUT_S = 90.0
COMPLAINT_BYTES = 4096
# Under this much memory the idle host's ~65 MB weighs more than the second it saves a new room:
# an 8 GB Mac is already swapping. A margin over 8 GiB, since the OS reports a little less.
WARM_HOST_MIN_MEMORY = 12 * 2**30


def memory_bytes() -> int | None:
    """This computer's memory, or None where the OS does not say."""
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (AttributeError, ValueError, OSError):
        return None


def warm_by_default() -> bool:
    if "PLURAL_NO_WARM_HOST" in os.environ:
        return False
    memory = memory_bytes()
    return memory is None or memory >= WARM_HOST_MIN_MEMORY


class RoomError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def free_port() -> int:
    """A loopback port nobody uses now, for a room that listens on this computer."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def host_command() -> list[str]:
    """How to run the host: `PLURAL_HOST_CMD`, else the `plural` installed beside us."""
    configured = (os.environ.get("PLURAL_HOST_CMD") or "").strip()
    if configured:
        # One program when a file is there, though its path holds a space ("Program Files").
        return [configured] if Path(configured).is_file() else configured.split()
    # On Windows the program beside us is `plural.exe`.
    beside = Path(sys.executable).parent / ("plural.exe" if sys.platform == "win32" else "plural")
    if beside.exists():
        return [str(beside)]
    # On Windows `which` looks in the current folder before PATH, and a program found there
    # would be whatever a project brought: only one named in full by PATH is taken.
    found = find("plural")
    if sys.platform != "win32":
        return [found or "plural"]
    # A bare name would be looked for in the current folder when it is started.
    return [found or str(beside)]


class HostControl:
    """The control channel of a host child: requests on its stdin, answers on its stdout."""

    def __init__(self, process: asyncio.subprocess.Process) -> None:
        assert process.stdout is not None
        assert process.stderr is not None
        self._process = process
        self._pending: dict[str, asyncio.Future[dict[str, object]]] = {}
        # Told the host's new links when it moves or renews its token, unasked.
        self.on_links: Callable[[Mapping[str, object]], None] | None = None
        self.reading = asyncio.create_task(self._read(process.stdout))
        # The end of what the host wrote to stderr, for the log when it stops by itself.
        self.complaint = b""
        self.listening = asyncio.create_task(self._listen(process.stderr))

    async def _listen(self, stream: asyncio.StreamReader) -> None:
        """Reads stderr for as long as the host runs: a full pipe would stop it mid-work."""
        while chunk := await stream.read(COMPLAINT_BYTES):
            self.complaint = (self.complaint + chunk)[-COMPLAINT_BYTES:]

    async def _read(self, stream: asyncio.StreamReader) -> None:
        try:
            while line := await stream.readline():
                text = line.decode(errors="replace").strip()
                if not text.startswith("{"):
                    continue
                with suppress(json.JSONDecodeError):
                    parsed: object = json.loads(text)
                    if isinstance(parsed, dict):
                        message = cast("dict[str, object]", parsed)
                        if message.get("type") == "links" and self.on_links is not None:
                            self.on_links(message)
                            continue
                        waiting = self._pending.pop(str(message.get("id")), None)
                        if waiting is not None and not waiting.done():
                            waiting.set_result(message)
        finally:
            for waiting in self._pending.values():
                if not waiting.done():
                    waiting.set_exception(RoomError("host_failed", "the host stopped"))
            self._pending.clear()

    async def configure(self, config: AgentConfig) -> str:
        """Switch the host's agent. The key goes down the pipe, never into a log or an answer."""
        payload = config.model_dump(mode="json", exclude_none=True)
        if config.api_key is not None:
            payload["api_key"] = config.api_key.get_secret_value()
        answer = await self._ask({"type": "configure", "config": payload}, "agent_failed")
        return str(answer.get("agent") or "")

    async def relay(self, *, on: bool) -> tuple[str, str]:
        """Turn the relay on or off under the running room. Returns its host and guest links."""
        message = {"type": "relay_on"} if on else {"type": "relay_off"}
        answer = await self._ask(message, "relay_failed")
        return str(answer["host_link"]), str(answer["guest_link"])

    async def _ask(self, message: Mapping[str, object], failed: str) -> dict[str, object]:
        """One request to the host and its answer; a refusal is a `RoomError` of code `failed`."""
        request_id = uuid4().hex
        waiting: asyncio.Future[dict[str, object]] = asyncio.get_running_loop().create_future()
        self._pending[request_id] = waiting
        stdin = self._process.stdin
        if stdin is None or stdin.is_closing():
            self._pending.pop(request_id, None)
            raise RoomError("host_failed", "the host stopped")
        stdin.write(json.dumps({"id": request_id, **message}).encode() + b"\n")
        try:
            await stdin.drain()
            answer = await asyncio.wait_for(waiting, CONTROL_TIMEOUT_S)
        except (OSError, TimeoutError) as error:
            self._pending.pop(request_id, None)
            raise RoomError(failed, "the host did not answer in time") from error
        if answer.get("ok") is not True:
            raise RoomError(failed, str(answer.get("error") or "the host did not say why"))
        return answer


def _notes(ready: dict[str, object]) -> tuple[str, ...]:
    found = ready.get("notes")
    if not isinstance(found, list):
        return ()
    return tuple(str(note) for note in cast("list[object]", found))


@dataclass(slots=True)
class Room:
    room: str
    guest_link: str
    host_link: str
    folder: Path
    title: str | None
    process: asyncio.subprocess.Process
    control: HostControl = field(repr=False)
    agent: str = ""
    # What the person should know about the folder a room was taken over into, if anything.
    notes: tuple[str, ...] = ()
    watcher: asyncio.Task[None] | None = field(default=None, repr=False)
    organization: str | None = None
    # The host link on this computer, with the relay on or off; empty from an older host.
    local_link: str = ""
    # Started to stay on this computer: only the apps here may open it to others.
    local: bool = False

    def readdress(self, links: Mapping[str, object]) -> None:
        """The links the host said it is reached at now; a link it did not send stays."""
        self.host_link = str(links.get("host_link") or self.host_link)
        self.guest_link = str(links.get("guest_link") or self.guest_link)
        self.local_link = str(links.get("local_link") or self.local_link)

    def public(self) -> dict[str, object]:
        return {
            "room": self.room,
            "guest_link": self.guest_link,
            "host_link": self.host_link,
            "local_link": self.local_link,
            "folder": self.folder.name,
            "title": self.title,
            "agent": self.agent,
            **({"notes": list(self.notes)} if self.notes else {}),
            **({"organization": self.organization} if self.organization else {}),
        }


class Rooms:
    """Hosts the daemon started: `plural host --json` children that end with their stdin."""

    def __init__(
        self,
        command: Sequence[str] | None = None,
        *,
        limit: int = MAX_ROOMS,
        warm: bool | None = None,
    ) -> None:
        self._command = list(command) if command is not None else host_command()
        self._limit = limit
        # One idle `plural warm` process with the host's modules loaded, which the next room
        # takes instead of starting a cold interpreter. Off for a command given by a test, and on
        # a computer with little memory.
        self._warm = warm if warm is not None else command is None and warm_by_default()
        self._idle: asyncio.subprocess.Process | None = None
        self._rooms: dict[str, Room] = {}
        self._starting = 0
        self._closing = False
        self._refill: asyncio.Task[None] | None = None

    async def prewarm(self) -> None:
        """Have one idle host ready. Never raises: a room then starts cold, as it always did."""
        if not self._warm or self._closing:
            return
        if self._idle is not None and self._idle.returncode is None:
            return
        try:
            self._idle = await asyncio.create_subprocess_exec(
                *self._command,
                "warm",
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except OSError as error:
            self._idle = None
            log.info("daemon.warm_host_unavailable", error=str(error))

    async def _spawn(
        self, arguments: list[str], takeover: str | None
    ) -> asyncio.subprocess.Process:
        """A host process for these `host` arguments: the idle one if there is one. A link to take
        a room over with holds a person's pass, so it is not among the arguments a process shows."""
        idle, self._idle = self._idle, None
        if idle is not None and idle.returncode is None and idle.stdin is not None:
            try:
                told = [*arguments, "--takeover", takeover] if takeover else arguments
                idle.stdin.write(json.dumps(["host", *told]).encode() + b"\n")
                await idle.stdin.drain()
            except OSError:
                await self._stop(idle)
            else:
                self._replenish()
                return idle
        elif idle is not None:
            await self._stop(idle)
        process = await asyncio.create_subprocess_exec(
            *self._command,
            "host",
            *arguments,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env={**os.environ, "PLURAL_TAKEOVER": takeover} if takeover else None,
        )
        self._replenish()
        return process

    def _replenish(self) -> None:
        if self._warm and not self._closing:
            self._refill = asyncio.create_task(self.prewarm(), name="warm-host")

    def listing(self) -> list[dict[str, object]]:
        return [room.public() for room in self._rooms.values()]

    def running(self, room: str) -> Room | None:
        return self._rooms.get(room)

    async def start(
        self,
        folder: Path,
        title: str | None,
        *,
        name: str | None = None,
        agent: AgentConfig | None = None,
        resume: str | None = None,
        takeover: str | None = None,
        local: bool = False,
        relay_on_request: bool = False,
        channel: str | None = None,
        audience: RoomVisibility | None = None,
        organization: str | None = None,
        notes_in: Path | None = None,
    ) -> Room:
        """A new room in `folder`, or with `resume` the saved session of that id, continued, or
        with `takeover` a room whose host was offered to this person, taken over (ADR 0019).
        With `local` the room stays on this computer: no relay, and a link only it reaches.
        With `relay_on_request` it is off the relay until `set_relay`, unless others come to it.
        `channel` shares the room on the hub, with `audience` there; without it the room is private,
        and `organization` says which one it is listed under on this computer.
        `notes_in` is the project whose notes the agent keeps, when that is not `folder`."""
        if len(self._rooms) + self._starting >= self._limit:
            raise RoomError("too_many_rooms", f"at most {self._limit} rooms at once")
        self._starting += 1
        try:
            return await self._launch(
                folder,
                title,
                name,
                agent,
                resume,
                takeover,
                local,
                relay_on_request,
                channel,
                audience,
                organization,
                notes_in,
            )
        finally:
            self._starting -= 1

    async def _launch(
        self,
        folder: Path,
        title: str | None,
        name: str | None,
        agent: AgentConfig | None,
        resume: str | None = None,
        takeover: str | None = None,
        local: bool = False,
        relay_on_request: bool = False,
        channel: str | None = None,
        audience: RoomVisibility | None = None,
        organization: str | None = None,
        notes_in: Path | None = None,
    ) -> Room:
        arguments = ["--json", "--workspace", str(folder)]
        if local:
            # Its own port: the host's usual one is taken by the first such room.
            arguments += ["--local", "--port", str(free_port())]
        if resume:
            arguments += ["--room", resume]
        if title:
            arguments += ["--title", title]
        if name:
            arguments += ["--name", name]
        if relay_on_request and not local:
            arguments += ["--relay-on-request"]
        if channel and not local:
            arguments += ["--channel", channel]
            if audience:
                arguments += ["--audience", audience]
        if organization:
            arguments += ["--organization", organization]
        if notes_in:
            arguments += ["--notes-in", str(notes_in)]
        try:
            process = await self._spawn(arguments, takeover)
        except OSError as error:
            raise RoomError("host_missing", f"could not run {self._command[0]}: {error}") from error
        try:
            return await self._greet(process, folder, title, agent, takeover, organization, local)
        except BaseException:
            # Also when whoever asked is gone (a phone that lost its connection): nobody would
            # know this host, and it holds the session.
            await self._stop(process)
            raise

    async def _greet(
        self,
        process: asyncio.subprocess.Process,
        folder: Path,
        title: str | None,
        agent: AgentConfig | None,
        takeover: str | None,
        organization: str | None,
        local: bool,
    ) -> Room:
        """The room of a host that was just started, once it is ready and runs its agent."""
        try:
            ready = await asyncio.wait_for(
                self._read_ready(process), TAKEOVER_TIMEOUT_S if takeover else READY_TIMEOUT_S
            )
        except TimeoutError as error:
            raise RoomError("host_timeout", "the host did not start in time") from error
        room = Room(
            room=str(ready["room"]),
            guest_link=str(ready["guest_link"]),
            host_link=str(ready["host_link"]),
            folder=folder,
            title=title,
            process=process,
            control=HostControl(process),
            notes=_notes(ready),
            organization=organization,
            local_link=str(ready.get("local_link") or ""),
            local=local,
        )
        room.control.on_links = room.readdress
        if agent is not None:
            room.agent = await room.control.configure(agent)
        self._rooms[room.room] = room
        room.watcher = asyncio.create_task(self._forget_when_done(room))
        return room

    @staticmethod
    async def _read_ready(process: asyncio.subprocess.Process) -> dict[str, object]:
        assert process.stdout is not None
        assert process.stderr is not None
        while True:
            line = await process.stdout.readline()
            if not line:
                errors = (await process.stderr.read()).decode(errors="replace").strip()
                raise RoomError("host_failed", errors[-400:] or "the host stopped at start")
            text = line.decode(errors="replace").strip()
            if text.startswith("{"):
                with suppress(json.JSONDecodeError):
                    parsed: object = json.loads(text)
                    if isinstance(parsed, dict):
                        message = cast("dict[str, object]", parsed)
                        if message.get("type") == "ready":
                            return message

    async def _forget_when_done(self, room: Room) -> None:
        code = await room.process.wait()
        room.control.reading.cancel()
        self._rooms.pop(room.room, None)
        # A program the host left behind may still hold the pipe: what came by now will do.
        await asyncio.wait({room.control.listening}, timeout=1)
        room.control.listening.cancel()
        complaint = room.control.complaint.decode(errors="replace").strip()
        log.info("daemon.room_ended", room=room.room, code=code, error=complaint[-300:] or None)

    async def set_agent(self, room_id: str, agent: AgentConfig) -> str | None:
        """Switch a room's agent. None if there is no such room."""
        room = self._rooms.get(room_id)
        if room is None:
            return None
        room.agent = await room.control.configure(agent)
        return room.agent

    async def set_relay(self, room_id: str, *, on: bool) -> Room | None:
        """Open a room to other computers, or close it to them, while it runs. None if there is
        no such room."""
        room = self._rooms.get(room_id)
        if room is None:
            return None
        room.host_link, room.guest_link = await room.control.relay(on=on)
        return room

    async def stop(self, room_id: str) -> bool:
        room = self._rooms.get(room_id)
        if room is None:
            return False
        await self._stop(room.process)
        return True

    @staticmethod
    async def _stop(process: asyncio.subprocess.Process) -> None:
        if process.returncode is None and process.stdin is not None:
            with suppress(OSError):
                process.stdin.close()
            try:
                await asyncio.wait_for(process.wait(), STOP_TIMEOUT_S)
            except TimeoutError:
                process.kill()
                await process.wait()

    async def close(self) -> None:
        self._closing = True
        if self._refill is not None:
            with suppress(asyncio.CancelledError):
                await self._refill
        if self._idle is not None:
            await self._stop(self._idle)
            self._idle = None
        await asyncio.gather(*(self._stop(room.process) for room in list(self._rooms.values())))
