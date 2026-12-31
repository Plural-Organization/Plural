import asyncio
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path

import pytest
from websockets.asyncio.client import ClientConnection
from websockets.exceptions import ConnectionClosed

from plural.client.reconnect import JoinLink, SessionClient
from plural.host.bootstrap import build_host
from plural.host.config import HostSettings
from plural.host.transport import relay_link
from plural.protocol.commands import TypingSet
from plural.protocol.events import ChatPosted, ParticipantTyping, SessionWelcome
from tests.doubles import FakeProvider, reply
from tests.e2e.support import (
    CLIENT,
    ROOM,
    RelayServer,
    Session,
    Watcher,
    running_session,
)
from tests.ports import free_port

OUTAGE_S = 1.0


async def talk_until_heard(speaker: Watcher, listener: Watcher, timeout: float = 30) -> None:
    async with asyncio.timeout(timeout):
        while True:
            try:
                await speaker.client.send(TypingSet(typing=True))
                await listener.next(ParticipantTyping, timeout=1.0)
                return
            except (ConnectionError, ConnectionClosed, TimeoutError, OSError):
                await asyncio.sleep(0.1)


async def test_guests_and_the_host_come_back_after_the_relay_restarts(tmp_path: Path) -> None:
    provider = FakeProvider([reply("ok")])
    async with running_session(tmp_path, relayed=True, provider=provider) as session:
        relay = session.relay
        assert relay is not None
        owner = await session.owner()
        guest = await session.guest("Alia")
        before = guest.client.projection.me_id
        await talk_until_heard(guest, owner)

        await relay.stop()
        await asyncio.sleep(OUTAGE_S)
        assert not guest._task.done()  # pyright: ignore[reportPrivateUsage]
        assert not owner._task.done()  # pyright: ignore[reportPrivateUsage]
        await relay.start()

        await talk_until_heard(guest, owner)
        assert guest.client.projection.me_id == before
        assert not guest._task.done()  # pyright: ignore[reportPrivateUsage]


async def test_the_relay_can_be_down_for_longer_than_a_blip(tmp_path: Path) -> None:
    provider = FakeProvider([reply("ok")])
    async with running_session(tmp_path, relayed=True, provider=provider) as session:
        relay = session.relay
        assert relay is not None
        owner = await session.owner()
        guest = await session.guest("Alia")
        await relay.stop()
        await asyncio.sleep(8)
        await relay.start()
        await talk_until_heard(guest, owner, timeout=40)


async def test_a_restarted_host_takes_its_room_back_and_guests_keep_their_seat(
    tmp_path: Path,
) -> None:
    relay = RelayServer()
    await relay.start()
    workspace = tmp_path / "ws"
    workspace.mkdir()
    settings = HostSettings(
        workspace=workspace,
        data_dir=tmp_path / "data",
        room=ROOM,
        port=free_port(),
        relay_url=relay.url,
        provider="fake",
    )
    first = await build_host(settings, provider=FakeProvider([reply("ok")]))
    serving = asyncio.create_task(first.serve())
    session = Session(host=first, watchers=[], relay=relay)
    owner = await session.owner()
    guest = await session.guest("Alia")
    seat = guest.client.projection.me_id
    await talk_until_heard(guest, owner)

    serving.cancel()
    await asyncio.gather(serving, return_exceptions=True)
    await first.close()
    await asyncio.sleep(OUTAGE_S)
    assert not guest._task.done()  # pyright: ignore[reportPrivateUsage]

    second = await build_host(settings, provider=FakeProvider([reply("ok")]))
    serving = asyncio.create_task(second.serve())
    try:
        again = Watcher(SessionClient(JoinLink.parse(second.host_link), name="Host", client=CLIENT))
        session.watchers.append(again)
        await talk_until_heard(guest, again)
        assert guest.client.projection.me_id == seat
    finally:
        for watcher in session.watchers:
            await watcher.stop()
        serving.cancel()
        await asyncio.gather(serving, return_exceptions=True)
        await second.close()
        await relay.stop()


async def test_after_a_line_that_stood_still_too_long_nobody_misses_anything(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    flowing = asyncio.Event()
    flowing.set()

    async def pump(socket: ClientConnection, outbox: asyncio.Queue[str]) -> None:
        with suppress(ConnectionClosed):
            while True:
                text = await outbox.get()
                await flowing.wait()
                await socket.send(text)

    class Short(relay_link.Outbox):
        def __init__(self, _: int, end: Callable[[], None]) -> None:
            super().__init__(200, end)

    monkeypatch.setattr(relay_link, "Outbox", Short)
    monkeypatch.setattr(relay_link, "_pump", pump)
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        alia, _ = await session.guest("Alia"), await session.guest("Bek")
        flowing.clear()
        actor = session.host.actor
        said = [f"{number}" for number in range(150)]
        for text in said:
            await actor._emit(  # pyright: ignore[reportPrivateUsage]
                ChatPosted(message_id=f"m_{text}", author_id="p_host", text=text)
            )
        flowing.set()
        await alia.next(SessionWelcome)
        async with asyncio.timeout(5):
            while alia.client.projection.state.last_seq < actor.state.last_seq:
                await asyncio.sleep(0.05)
        chat = alia.client.projection.state.chat
        assert [entry.text for entry in chat] == said
