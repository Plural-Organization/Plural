"""A host that takes sealed connections (ADR 0037), through a relay that writes everything down."""

import asyncio
import json
import secrets
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from plural.client.reconnect import JoinLink
from plural.host.bootstrap import Host, build_host
from plural.protocol.codec import encode_command
from plural.protocol.commands import ChatSend, Command, SessionHello
from plural.protocol.envelope import Envelope
from plural.protocol.events import ChatPosted
from plural.protocol.models import Role
from plural.protocol.sealed import SealData, SealWelcome
from plural.relay.rooms import Outbox
from plural.security.room_channel import Greeting, Met
from plural.security.tokens import b64encode
from tests.doubles import FakeProvider
from tests.e2e.support import CLIENT, RelayServer, Watcher, running_session
from tests.e2e.test_handover import ROOM, Room, offered, stop, take_over
from tests.e2e.test_handover import link_for as token_link
from tests.e2e.test_handover import room as room

SECRET = "the launch code is 4471"


@pytest.fixture
def written(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Everything the relay passes on, both ways."""
    seen: list[str] = []
    push = Outbox.push

    def record(self: Outbox, text: str) -> bool:
        seen.append(text)
        return push(self, text)

    monkeypatch.setattr(Outbox, "push", record)
    return seen


def key_in(link: str) -> str:
    [key] = parse_qs(urlsplit(link).query)["key"]
    return key


def plain_link(host: Host) -> str:
    """An invite as hosts before ADR 0037 made them."""
    return host.invites.create(Role.PARTICIPANT, 600).link.split("&key=")[0]


class Sealed:
    """A client on the channel, as bare as it can be, so a test can also do what no client does."""

    def __init__(self, socket: ClientConnection, room: str, met: Met) -> None:
        self.socket, self.room, self.met = socket, room, met

    async def send(self, command: Command, token: str | None = None) -> None:
        envelope = encode_command(
            command,
            envelope_id=f"c_{secrets.token_hex(4)}",
            room=self.room,
            ts=datetime.now(UTC),
            token=token,
        )
        data = self.met.channel.seal(envelope.model_dump_json())
        await self.socket.send(SealData(data=data).model_dump_json())

    async def until(self, kind: str) -> Envelope:
        async with asyncio.timeout(10):
            while True:
                data = SealData.model_validate_json(await self.socket.recv()).data
                envelope = Envelope.model_validate_json(self.met.channel.open(data))
                if envelope.type == kind:
                    return envelope


@asynccontextmanager
async def sealed(link: str, key: str | None = None) -> AsyncGenerator[Sealed]:
    parsed = JoinLink.parse(link)
    async with connect(parsed.url) as socket:
        greeting = Greeting(parsed.room, key or key_in(link))
        await socket.send(greeting.hello.model_dump_json())
        met = greeting.finish(SealWelcome.model_validate_json(await socket.recv()))
        yield Sealed(socket, parsed.room, met)


async def open_for_guests(host: Host) -> None:
    """The apps knock again by themselves; the bare client here needs the host to be there."""
    assert host.relay.link is not None
    async with asyncio.timeout(10):
        await host.relay.link.settled()


async def joined(client: Sealed, link: str, name: str) -> str:
    """Says hello with the link's invite and gives back the token it got."""
    hello = SessionHello(client=CLIENT, name=name, invite=JoinLink.parse(link).invite)
    await client.send(hello)
    return str((await client.until("session.welcome")).payload["token"])


async def test_the_relay_reads_nothing_of_a_sealed_connection(
    tmp_path: Path, written: list[str]
) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        async with sealed(link) as alia:
            token = await joined(alia, link, "Alia Nur")
            await alia.send(ChatSend(text=SECRET), token)
            assert (await alia.until("chat.posted")).payload["text"] == SECRET
            invite = JoinLink.parse(link).invite
            assert invite is not None
            everything = "\n".join(written)
            assert "seal.data" in everything
            for private in (SECRET, token, invite, "Alia Nur", "session.hello", "notes"):
                assert private not in everything, private

        # The same words of a client without the channel are there, so the relay does write.
        plain = await session.watch(plain_link(session.host), "Cleo")
        await plain.client.send(ChatSend(text=SECRET))
        await plain.next(ChatPosted)
        assert SECRET in "\n".join(written)


@pytest.mark.parametrize("relayed", [True, False])
async def test_sealed_and_plain_clients_share_a_room(tmp_path: Path, relayed: bool) -> None:
    async with running_session(tmp_path, relayed=relayed, provider=FakeProvider([])) as session:
        cleo = await session.watch(plain_link(session.host), "Cleo")
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        async with sealed(link) as alia:
            token = await joined(alia, link, "Alia")
            await cleo.client.send(ChatSend(text="from Cleo"))
            assert (await alia.until("chat.posted")).payload["text"] == "from Cleo"
            await alia.send(ChatSend(text="from Alia"), token)
            while (await cleo.next(ChatPosted)).text != "from Alia":
                pass


@pytest.mark.parametrize("relayed", [True, False])
@pytest.mark.parametrize("wrong", ["plain", "forged", "again"])
async def test_a_broken_channel_ends_that_connection_and_no_other(
    tmp_path: Path, relayed: bool, wrong: str
) -> None:
    async with running_session(tmp_path, relayed=relayed, provider=FakeProvider([])) as session:
        cleo = await session.watch(plain_link(session.host), "Cleo")
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        async with sealed(link) as alia:
            await joined(alia, link, "Alia")
            bodies = {
                "plain": json.dumps({"type": "session.hello"}),
                "forged": SealData(data=b64encode(b"x" * 40)).model_dump_json(),
                "again": Greeting(alia.room, "k" * 43).hello.model_dump_json(),
            }
            await alia.socket.send(bodies[wrong])
            await cut_off(alia.socket)
        await still_there(cleo)


@pytest.mark.parametrize("relayed", [True, False])
async def test_a_greeting_nobody_could_mean_does_not_trouble_the_room(
    tmp_path: Path, relayed: bool
) -> None:
    async with running_session(tmp_path, relayed=relayed, provider=FakeProvider([])) as session:
        cleo = await session.guest("Cleo")
        url = JoinLink.parse(session.host.host_link).url
        for body in (
            {"type": "seal.hello", "v": 1, "ephemeral": b64encode(bytes(32))},
            {"type": "seal.hello", "v": 9, "ephemeral": "k" * 43},
            {"type": "seal.data", "data": "AAAA"},
        ):
            async with connect(url) as socket:
                await socket.send(json.dumps(body))
                await cut_off(socket)
        await still_there(cleo)


async def cut_off(socket: ClientConnection) -> None:
    async with asyncio.timeout(5):
        with suppress(ConnectionClosed):
            while True:
                await socket.recv()


async def still_there(watcher: Watcher) -> None:
    await watcher.client.send(ChatSend(text="still here"))
    assert (await watcher.next(ChatPosted)).text == "still here"


async def test_every_link_names_the_key_the_host_proves(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        host = session.host
        await open_for_guests(host)
        links = (host.host_link, host.room_link.link, host.invites.create(Role.VIEWER, 60).link)
        assert len({key_in(link) for link in links}) == 1
        for link in links:
            async with sealed(link) as client:
                assert client.met.host_key == key_in(link)


async def test_the_key_stays_the_same_while_the_relay_is_turned_on_and_off(tmp_path: Path) -> None:
    relay = RelayServer()
    await relay.start()
    try:
        async with running_session(tmp_path, relayed=False, provider=FakeProvider([])) as session:
            host = session.host
            key = key_in(host.local_link)
            for _ in range(2):
                await host.go_online(relay.url)
                for link in (host.local_link, host.host_link, host.room_link.link):
                    assert key_in(link) == key
                    async with sealed(link) as client:
                        assert client.met.host_key == key
                assert host.room_link.link.startswith(relay.url)
                await host.go_offline()
                assert host.room_link.link.startswith(host.local_url)
    finally:
        await relay.stop()


async def test_a_client_of_the_old_host_follows_the_room_to_the_new_one(room: Room) -> None:
    old_link = room.host.room_link.link
    _, alia, _ = await offered(room)
    new_host, serving = await take_over(room, token_link(room, alia), "Alia")
    try:
        new_key = key_in(new_host.room_link.link)
        assert new_key != key_in(old_link)
        await open_for_guests(new_host)
        async with sealed(old_link) as client:
            assert client.met.host_key == new_key
    finally:
        await stop(serving)

    # The old host's word is in the session: it outlives this host and goes along to the next one.
    room.later.remove(new_host)
    await new_host.close()
    again = await build_host(room.settings("Alia", room=ROOM), provider=FakeProvider([]))
    room.later.append(again)
    assert again.relay.link is not None
    assert len(again.relay.link.successions) == 1
