"""A handover between two real `plural` processes, the way the terminal client runs them."""

import asyncio
import json
import subprocess
import sys
from collections.abc import AsyncGenerator
from contextlib import suppress
from pathlib import Path
from typing import IO, Any

import pytest
from tests.e2e.support import CLIENT, RelayServer, Watcher
from tests.system_env import BARE_ENV, handover_on_windows

from plural.client.reconnect import JoinLink, SessionClient
from plural.daemon.rooms import RoomError, Rooms
from plural.protocol.commands import HostHandoverOffer, PromptSubmit
from plural.protocol.events import HostHandoverOffered, RunEnded, SessionWelcome
from plural.protocol.models import HOST_PARTICIPANT_ID, Role
from plural.storage.sessions import SessionInfo, read_session, session_path

ROOM = "r_process_handover"
HOST = str(Path(sys.executable).parent / "plural")


def start(tmp: Path, who: str, *args: str, relay: str) -> subprocess.Popen[str]:
    workspace = tmp / f"ws_{who}"
    workspace.mkdir(exist_ok=True)
    environment = {
        "PLURAL_DATA_DIR": str(tmp / f"data_{who}"),
        "PLURAL_PROVIDER": "fake",
        **BARE_ENV,
        "HOME": str(tmp),
    }
    return subprocess.Popen(
        [
            HOST,
            "host",
            "--json",
            "--relay",
            relay,
            "--mcp-url",
            "",
            "--workspace",
            str(workspace),
            "--name",
            who,
            *args,
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=environment,
        text=True,
    )


async def line(stream: IO[str] | None) -> dict[str, Any]:
    assert stream is not None
    async with asyncio.timeout(60):
        raw = await asyncio.to_thread(stream.readline)
    assert raw, "the host closed its output"
    return json.loads(raw)


async def answer(stream: IO[str] | None) -> dict[str, Any]:
    """The host's answer to a request: the links it also says unasked when it moves are passed."""
    while (found := await line(stream)).get("type") == "links":
        assert found["host_link"]
    return found


@pytest.fixture
async def relay() -> AsyncGenerator[RelayServer]:
    server = RelayServer()
    await server.start()
    try:
        yield server
    finally:
        await server.stop()


@handover_on_windows
async def test_two_host_processes_hand_a_room_over(tmp_path: Path, relay: RelayServer) -> None:
    old = start(tmp_path, "Bob", "--room", ROOM, "--admission", "open", relay=relay.url)
    new: subprocess.Popen[str] | None = None
    watchers: list[Watcher] = []
    try:
        ready = await line(old.stdout)
        assert ready["type"] == "ready"
        assert "notes" not in ready  # an ordinary host says nothing about a takeover

        async def watch(link: str, name: str) -> Watcher:
            watcher = Watcher(SessionClient(JoinLink.parse(link), name=name, client=CLIENT))
            watchers.append(watcher)
            await watcher.next(SessionWelcome)
            return watcher

        owner = await watch(ready["host_link"], "Bob")
        alia = await watch(ready["guest_link"], "Alia")
        await alia.client.send(PromptSubmit(text="hello"))
        await owner.next(RunEnded)
        me = alia.client.projection.me
        assert me is not None
        assert me.role is Role.PARTICIPANT
        welcome = next(e for e in alia.events if isinstance(e, SessionWelcome))
        await owner.client.send(HostHandoverOffer(participant_id=me.id))
        await alia.next(HostHandoverOffered)

        own_link = f"{relay.url}/{ROOM}?token={welcome.token}"
        new = start(tmp_path, "Alia", "--takeover", own_link, relay=relay.url)
        taken = await line(new.stdout)
        assert taken["type"] == "ready"
        assert taken["room"] == ROOM
        # Her folder is not the old host's, and she is told so before the agent works in it.
        assert taken["host_link"].startswith(f"{relay.url}/{ROOM}?token=")

        # The old process says it is done with the room, and ends without failing.
        said = await line(old.stdout)
        assert said == {"type": "handed_over"}
        assert await asyncio.to_thread(old.wait, 30) == 0

        # The room is the same one, with Alia as its host and Bob in it as a participant.
        boss = await watch(taken["host_link"], "Alia")
        assert boss.client.projection.me is not None
        assert boss.client.projection.me.id == HOST_PARTICIPANT_ID
        assert boss.client.projection.state.participants[HOST_PARTICIPANT_ID].name == "Alia"
        assert boss.client.projection.state.handovers == 1
        assert any(e.text == "hello" for e in boss.client.projection.state.transcript)
    finally:
        for watcher in watchers:
            await watcher.stop()
        for child in (old, new):
            if child is not None and child.poll() is None:
                if child.stdin is not None:
                    with suppress(OSError):
                        child.stdin.close()
                child.terminate()
                with suppress(subprocess.TimeoutExpired):
                    child.wait(timeout=10)


@handover_on_windows
async def test_the_daemon_takes_a_room_over_for_the_web_client(
    tmp_path: Path, relay: RelayServer
) -> None:
    """What the web client's "take over" does: the daemon starts the new host, as the page asks."""
    old = start(tmp_path, "Bob", "--room", ROOM, "--admission", "open", relay=relay.url)
    rooms = Rooms([HOST])
    watchers: list[Watcher] = []
    folder = tmp_path / "web_ws"
    folder.mkdir()
    try:
        ready = await line(old.stdout)
        owner = Watcher(
            SessionClient(JoinLink.parse(ready["host_link"]), name="Bob", client=CLIENT)
        )
        alia = Watcher(
            SessionClient(JoinLink.parse(ready["guest_link"]), name="Alia", client=CLIENT)
        )
        watchers += [owner, alia]
        await owner.next(SessionWelcome)
        welcome = await alia.next(SessionWelcome)
        me = alia.client.projection.me
        assert me is not None
        await owner.client.send(HostHandoverOffer(participant_id=me.id))
        await alia.next(HostHandoverOffered)

        with pytest.MonkeyPatch.context() as env:
            env.setenv("PLURAL_DATA_DIR", str(tmp_path / "data_web"))
            env.setenv("PLURAL_PROVIDER", "fake")
            taken = await rooms.start(
                folder, None, name="alia", takeover=f"{relay.url}/{ROOM}?token={welcome.token}"
            )
        assert taken.room == ROOM
        assert taken.host_link.startswith(f"{relay.url}/{ROOM}?token=")
        assert rooms.running(ROOM) is taken

        # The page goes to the new host the moment the daemon answers: the relay has given the room
        # to it by then, so the old host never meets a token it cannot read.
        boss = Watcher(SessionClient(JoinLink.parse(taken.host_link), name="Alia", client=CLIENT))
        watchers.append(boss)
        await boss.next(SessionWelcome)
        assert boss.client.projection.me is not None
        assert boss.client.projection.me.id == HOST_PARTICIPANT_ID
        assert await line(old.stdout) == {"type": "handed_over"}
    finally:
        for watcher in watchers:
            await watcher.stop()
        await rooms.close()
        if old.poll() is None:
            old.terminate()
            with suppress(subprocess.TimeoutExpired):
                old.wait(timeout=10)


async def test_a_takeover_nobody_offered_says_why_to_the_page(
    tmp_path: Path, relay: RelayServer
) -> None:
    old = start(tmp_path, "Bob", "--room", ROOM, "--admission", "open", relay=relay.url)
    rooms = Rooms([HOST])
    folder = tmp_path / "web_ws"
    folder.mkdir()
    watcher: Watcher | None = None
    try:
        ready = await line(old.stdout)
        watcher = Watcher(
            SessionClient(JoinLink.parse(ready["guest_link"]), name="Alia", client=CLIENT)
        )
        welcome = await watcher.next(SessionWelcome)
        with pytest.MonkeyPatch.context() as env:
            env.setenv("PLURAL_DATA_DIR", str(tmp_path / "data_web"))
            env.setenv("PLURAL_PROVIDER", "fake")
            with pytest.raises(RoomError) as refused:
                await rooms.start(
                    folder, None, takeover=f"{relay.url}/{ROOM}?token={welcome.token}"
                )
        assert "nobody has offered you the host" in str(refused.value)
        assert rooms.listing() == []
    finally:
        if watcher is not None:
            await watcher.stop()
        await rooms.close()
        old.terminate()
        with suppress(subprocess.TimeoutExpired):
            old.wait(timeout=10)


async def test_a_host_process_is_told_to_leave_the_relay_and_come_back(
    tmp_path: Path, relay: RelayServer
) -> None:
    host = start(tmp_path, "Bob", "--room", ROOM, relay=relay.url)
    file = tmp_path / "data_Bob" / "running" / f"{ROOM}.json"
    owner: Watcher | None = None

    async def ask(request: dict[str, str]) -> dict[str, Any]:
        assert host.stdin is not None
        host.stdin.write(json.dumps(request) + "\n")
        host.stdin.flush()
        return await answer(host.stdout)

    try:
        ready = await line(host.stdout)
        assert ready["local_link"].startswith("ws://127.0.0.1:")
        owner = Watcher(
            SessionClient(JoinLink.parse(ready["local_link"]), name="Bob", client=CLIENT)
        )
        await owner.next(SessionWelcome)

        off = await ask({"id": "1", "type": "relay_off"})
        assert (off["ok"], off["host_link"]) == (True, ready["local_link"])
        written = json.loads(file.read_text())
        assert written["host_link"] == written["local_link"] == ready["local_link"]

        on = await ask({"id": "2", "type": "relay_on", "relay": relay.url})
        assert (on["ok"], on["host_link"]) == (True, ready["host_link"])
        assert on["guest_link"] == ready["guest_link"]
        assert json.loads(file.read_text())["host_link"] == ready["host_link"]
        assert sum(isinstance(event, SessionWelcome) for event in owner.events) == 1
    finally:
        if owner is not None:
            await owner.stop()
        if host.stdin is not None:
            host.stdin.close()
        assert await asyncio.to_thread(host.wait, 30) == 0
    assert not file.exists()


async def test_a_room_stays_off_the_relay_until_it_is_opened_and_comes_back_the_way_it_was(
    tmp_path: Path, relay: RelayServer
) -> None:
    async def run(*requests: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """One life of the room: its ready line, then the host's answer to each request."""
        host = start(tmp_path, "Bob", "--room", ROOM, "--relay-on-request", relay=relay.url)
        try:
            ready = await line(host.stdout)
            # Somebody has to have been there for the session to be kept.
            owner = Watcher(
                SessionClient(JoinLink.parse(ready["local_link"]), name="Bob", client=CLIENT)
            )
            try:
                await owner.next(SessionWelcome)
                answers: list[dict[str, Any]] = []
                for request in requests:
                    assert host.stdin is not None
                    host.stdin.write(json.dumps({"id": "1", "type": request}) + "\n")
                    host.stdin.flush()
                    answers.append(await answer(host.stdout))
            finally:
                await owner.stop()
            return ready, answers
        finally:
            if host.stdin is not None:
                host.stdin.close()
            assert await asyncio.to_thread(host.wait, 30) == 0

    def info() -> SessionInfo:
        found = read_session(session_path(tmp_path / "data_Bob", ROOM))
        assert found is not None
        return found

    ready, _ = await run()
    assert ready["host_link"] == ready["local_link"]
    assert ready["guest_link"].startswith("ws://127.0.0.1:")
    # The host alone is one person: nobody else ever had the link.
    assert (info().open, info().people) == (False, 1)

    host = start(tmp_path, "Bob", "--room", ROOM, relay=relay.url)
    await line(host.stdout)
    assert host.stdin is not None
    host.stdin.close()
    assert await asyncio.to_thread(host.wait, 30) == 0
    assert info().open

    ready, (off,) = await run("relay_off")
    assert ready["host_link"].startswith(f"{relay.url}/{ROOM}?token=")
    assert off["ok"] is True
    ready, _ = await run()
    assert ready["host_link"] == ready["local_link"]
