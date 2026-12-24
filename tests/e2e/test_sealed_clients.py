"""The clients on the sealed channel (ADR 0037): what the relay learns, and who they talk to."""

import asyncio
from dataclasses import replace
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from plural.client.reconnect import JoinLink, SessionClient
from plural.protocol.commands import ChatSend, PromptSubmit
from plural.protocol.events import ChatPosted, ParticipantJoined, ParticipantSealed, RunEnded
from plural.protocol.models import Role
from plural.security.room_channel import UnexpectedHost
from plural.security.tokens import TokenSigner
from tests.doubles import FakeProvider, reply
from tests.e2e.support import CLIENT, Watcher, running_session
from tests.e2e.test_handover import Room, link_for, offered, stop, take_over, token_of
from tests.e2e.test_handover import room as room
from tests.e2e.test_sealed_host import open_for_guests, plain_link
from tests.e2e.test_sealed_host import written as written

# Looked for in what the relay carries. The space is in no base64: "Alia" alone turns up in sealed
# text by chance, about once in five hundred runs.
ALIA = "Alia Nur"


def stranger() -> str:
    return TokenSigner(Ed25519PrivateKey.generate()).verifier.public_b64()


async def test_the_relay_reads_nothing_of_a_room_whose_people_are_all_on_the_channel(
    tmp_path: Path, written: list[str]
) -> None:
    provider = FakeProvider([reply("the cellar is under the stairs")])
    async with running_session(tmp_path, relayed=True, provider=provider) as session:
        owner, alia = await session.owner(), await session.guest(ALIA)
        await owner.client.send(PromptSubmit(text="where is the cellar"))
        await alia.next(RunEnded)
        await alia.client.send(ChatSend(text="thanks a lot"))
        assert (await owner.next(ChatPosted)).text == "thanks a lot"

        everything = "\n".join(written)
        private = ("cellar", "thanks a lot", ALIA, "session.", token_of(owner), token_of(alia))
        assert [words for words in private if words in everything] == []
        assert everything.count("seal.data") > 10


async def test_one_person_without_the_channel_opens_the_whole_room_to_the_relay(
    tmp_path: Path, written: list[str]
) -> None:
    """The limit of the channel, so that nobody calls such a room encrypted: the host tells each
    person everything, and to this one it can only say it in plain text."""
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        alia = await session.guest("Alia")
        await alia.client.send(ChatSend(text="before they came"))
        await alia.next(ChatPosted)
        assert "before they came" not in "\n".join(written)

        await session.watch(plain_link(session.host), "Cleo")
        await alia.client.send(ChatSend(text="now they are here"))
        await alia.next(ChatPosted)
        async with asyncio.timeout(5):
            while "now they are here" not in "\n".join(written):
                await asyncio.sleep(0.02)


async def test_the_room_knows_who_is_not_on_the_channel(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        alia = await session.guest("Alia")

        def open_here() -> set[str]:
            people = alia.client.projection.state.participants.values()
            return {person.name for person in people if person.connected and not person.sealed}

        await alia.client.send(ChatSend(text="hi"))
        await alia.next(ChatPosted)
        assert open_here() == set()

        cleo = await session.watch(plain_link(session.host), "Cleo")
        while (await alia.next(ParticipantJoined)).participant.name != "Cleo":
            pass
        assert open_here() == {"Cleo"}

        # One person on two devices is sealed only while both are.
        second = replace(
            JoinLink.parse(session.host.invites.create(Role.VIEWER, 60).link), key=None
        )
        plain = Watcher(
            SessionClient(replace(second, token=token_of(alia)), name="Alia", client=CLIENT)
        )
        assert not (await alia.next(ParticipantSealed)).sealed
        assert open_here() == {"Cleo", "Alia"}
        await plain.stop()
        assert (await alia.next(ParticipantSealed)).sealed
        assert open_here() == {"Cleo"}
        del cleo


async def test_many_messages_at_once_keep_their_order(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        owner, alia = await session.owner(), await session.guest("Alia")
        said = [f"message {number}" for number in range(15)]
        await asyncio.gather(*(alia.client.send(ChatSend(text=text)) for text in said))
        assert [(await owner.next(ChatPosted)).text for _ in said] == said


async def test_a_host_with_another_key_is_told_nothing(tmp_path: Path, written: list[str]) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        link = JoinLink.parse(session.host.invites.create(Role.PARTICIPANT, 600).link)
        client = SessionClient(replace(link, key=stranger()), name=ALIA, client=CLIENT)
        with pytest.raises(UnexpectedHost) as caught:
            await anext(client.events())
        assert caught.value.key == link.key
        assert link.invite is not None
        assert "seal.hello" in "\n".join(written)
        assert [word for word in (link.invite, ALIA, "seal.data") if word in str(written)] == []


async def test_a_client_goes_along_with_a_handover_and_leaves_the_old_key_behind(
    room: Room,
) -> None:
    _, alia, cleo = await offered(room)
    before = JoinLink.parse(room.host.room_link.link).key
    new_host, serving = await take_over(room, link_for(room, alia), "Alia")
    try:
        async with asyncio.timeout(15):
            # The key is known before the new host has let them in.
            while cleo.client.projection.state.handovers == 0:
                await asyncio.sleep(0.05)
        assert cleo.client.host_key != before
        assert cleo.client.host_key == JoinLink.parse(new_host.room_link.link).key
        await cleo.client.send(ChatSend(text="hello, new host"))
        assert new_host.actor.state.handovers == 1
    finally:
        await stop(serving)


def test_a_link_with_a_damaged_key_is_refused_rather_than_joined_without_it() -> None:
    key = stranger()
    assert JoinLink.parse(f"wss://r.example/r_1?invite=a&key={key}").key == key
    assert JoinLink.parse("wss://r.example/r_1?invite=a").key is None
    for damaged in ("", "short", key + "x"):
        with pytest.raises(ValueError, match="damaged key"):
            JoinLink.parse(f"wss://r.example/r_1?invite=a&key={damaged}")
