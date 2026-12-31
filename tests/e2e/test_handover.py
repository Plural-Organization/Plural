"""The host hands its seat to a participant on another computer, through a relay (ADR 0019)."""

import asyncio
from collections.abc import AsyncGenerator, Callable
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta, tzinfo
from email.utils import format_datetime
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.core.bash import sandbox_env
from plural.client.connection import CommandRejected, Wire
from plural.client.reconnect import JoinLink, SessionClient
from plural.host import actor, takeover
from plural.host.bootstrap import Host, build_host
from plural.host.config import HostSettings
from plural.host.handover import HandedAway
from plural.host.takeover import Takeover, TakeoverError
from plural.protocol.capability import CapabilityClaims
from plural.protocol.commands import (
    AdmissionSet,
    ApproverSet,
    ChatSend,
    ClientInfo,
    Command,
    HostHandoverAnswer,
    HostHandoverCancel,
    HostHandoverFetch,
    HostHandoverOffer,
    HostHandoverReady,
    PermissionModeSet,
    PromptSubmit,
    SessionHello,
)
from plural.protocol.envelope import ErrorCode
from plural.protocol.events import (
    HostHandoverAccepted,
    HostHandoverChunk,
    HostHandoverEnded,
    HostHandoverGrant,
    HostHandoverOffered,
    PromptAccepted,
    RunEnded,
    SessionWelcome,
)
from plural.protocol.models import (
    HOST_PARTICIPANT_ID,
    AdmissionMode,
    EntryKind,
    HandoverEnd,
    PermissionMode,
    Role,
)
from plural.relay import rooms
from plural.security.keys import load_or_create_host_key
from plural.security.seal import SealKey
from plural.security.service_time import heard
from plural.security.tokens import TokenSigner
from plural.storage.sessions import session_path
from tests.doubles import FakeProvider, reply
from tests.e2e.support import CLIENT, RelayServer, Watcher, running_session
from tests.ports import free_port

# A session id has at least four characters after the r_, as the ones a real host makes do.
ROOM = "r_handover_e2e"


@dataclass(slots=True)
class Room:
    relay: RelayServer
    tmp: Path
    host: Host
    serving: asyncio.Task[None]
    watchers: list[Watcher]
    # Hosts that came up on other computers, closed with the room.
    later: list[Host] = field(default_factory=list[Host])

    async def watch(self, link: str, name: str) -> Watcher:
        watcher = Watcher(SessionClient(JoinLink.parse(link), name=name, client=CLIENT))
        self.watchers.append(watcher)
        await watcher.next(SessionWelcome)
        return watcher

    async def owner(self) -> Watcher:
        return await self.watch(self.host.host_link, "Bob")

    async def guest(self, name: str) -> Watcher:
        return await self.watch(self.host.invites.create(Role.PARTICIPANT, 600).link, name)

    def settings(self, who: str, **over: Any) -> HostSettings:
        workspace = self.tmp / f"ws_{who}"
        workspace.mkdir(exist_ok=True)
        return HostSettings(
            workspace=workspace,
            data_dir=self.tmp / f"data_{who}",
            port=free_port(),
            relay_url=self.relay.url,
            approval_timeout_s=30,
            provider="fake",
            host_name=who,
            **over,
        )


@pytest.fixture
async def room(tmp_path: Path) -> AsyncGenerator[Room]:
    relay = RelayServer()
    await relay.start()
    provider = FakeProvider([reply("the first host answers")])
    scratch = Room(relay, tmp_path, None, None, [])  # type: ignore[arg-type]
    host = await build_host(scratch.settings("Bob", room=ROOM), provider=provider)
    serving = asyncio.create_task(host.serve())
    scratch.host, scratch.serving = host, serving
    try:
        yield scratch
    finally:
        for watcher in scratch.watchers:
            await watcher.stop()
        for other in scratch.later:
            await other.close()
        serving.cancel()
        with suppress(asyncio.CancelledError, HandedAway):
            await serving
        await host.close()
        await relay.stop()


def token_of(watcher: Watcher) -> str:
    welcome = next(e for e in watcher.events if isinstance(e, SessionWelcome))
    return welcome.token


def link_for(room: Room, watcher: Watcher) -> str:
    return f"{room.relay.url}/{ROOM}?token={token_of(watcher)}"


def person(watcher: Watcher) -> str:
    me = watcher.client.projection.me
    assert me is not None
    return me.id


async def rejected(call: object) -> ErrorCode:
    with pytest.raises(CommandRejected) as caught:
        await call  # type: ignore[misc]
    return caught.value.error.code


async def offered(room: Room) -> tuple[Watcher, Watcher, Watcher]:
    owner = await room.owner()
    alia = await room.guest("Alia")
    cleo = await room.guest("Cleo")
    await cleo.client.send(PromptSubmit(text="what is in notes.txt"))
    await owner.next(RunEnded)
    await owner.client.send(HostHandoverOffer(participant_id=person(alia)))
    await alia.next(HostHandoverOffered)
    # Each one hears it on a connection of their own, not all at the same moment.
    await cleo.next(HostHandoverOffered)
    return owner, alia, cleo


async def test_the_host_offers_its_seat_and_everyone_sees_it(room: Room) -> None:
    owner, _, cleo = await offered(room)
    assert cleo.client.projection.state.handover is not None
    assert cleo.client.projection.state.handover.name == "Alia"
    assert not cleo.client.projection.state.handover.accepted
    await owner.client.send(HostHandoverCancel())
    ended = await cleo.next(HostHandoverEnded)
    assert ended.reason is HandoverEnd.CANCELLED
    assert cleo.client.projection.state.handover is None


async def test_only_the_host_offers_and_only_the_one_offered_answers(room: Room) -> None:
    owner, _, cleo = await offered(room)
    assert await rejected(cleo.client.send(HostHandoverOffer(participant_id=person(cleo)))) is (
        ErrorCode.FORBIDDEN
    )
    answer = HostHandoverAnswer(accept=True, seal_key="k" * 43, host_key="k" * 43)
    assert await rejected(cleo.client.send(answer)) is ErrorCode.FORBIDDEN
    assert await rejected(owner.client.send(HostHandoverOffer(participant_id=person(cleo)))) is (
        ErrorCode.CONFLICT
    )


async def test_declining_ends_the_offer(room: Room) -> None:
    owner, alia, _ = await offered(room)
    await alia.client.send(HostHandoverAnswer(accept=False))
    assert (await owner.next(HostHandoverEnded)).reason is HandoverEnd.DECLINED


async def test_a_viewer_cannot_be_offered_the_seat(room: Room) -> None:
    owner = await room.owner()
    viewer = await room.watch(room.host.invites.create(Role.VIEWER, 600).link, "Dee")
    assert await rejected(owner.client.send(HostHandoverOffer(participant_id=person(viewer)))) is (
        ErrorCode.INVALID
    )


async def take_over(room: Room, link: str, who: str) -> tuple[Host, asyncio.Task[None]]:
    taking = Takeover(link, room.settings(who))
    new_host = await build_host(await taking.receive(), provider=FakeProvider([reply("done")]))
    room.later.append(new_host)
    await taking.finish(new_host)
    return new_host, asyncio.create_task(new_host.serve())


async def until(ready: Callable[[], bool]) -> None:
    async with asyncio.timeout(15):
        while not ready():
            await asyncio.sleep(0.05)


async def stop(serving: asyncio.Task[None]) -> None:
    serving.cancel()
    with suppress(asyncio.CancelledError, HandedAway):
        await serving


async def test_a_successor_that_left_its_seat_to_take_over_hides_nothing_from_the_others(
    room: Room,
) -> None:
    """The terminal client leaves the room before it starts the new host, so the old host writes
    after the pack, under numbers the new host gives to other events."""
    _, alia, cleo = await offered(room)
    link = link_for(room, alia)
    await alia.stop()
    new_host, serving = await take_over(room, link, "Alia")
    try:
        state = new_host.actor.state
        await until(lambda: cleo.client.projection.state.handovers == 1)
        await until(lambda: cleo.client.projection.state.last_seq == new_host.actor.state.last_seq)
        seen = cleo.client.projection.state.participants
        assert seen[HOST_PARTICIPANT_ID].name == state.participants[HOST_PARTICIPANT_ID].name
        assert seen[HOST_PARTICIPANT_ID].name == "Alia"
    finally:
        await stop(serving)


async def test_a_packed_session_takes_nothing_the_successor_would_miss(room: Room) -> None:
    owner, alia, cleo = await offered(room)
    key = SealKey().public_b64
    await alia.client.send(HostHandoverAnswer(accept=True, seal_key=key, host_key="k" * 43))
    # Accepted but not packed: what is said now still travels with the log.
    await cleo.client.send(ChatSend(text="still in the log"))
    await alia.client.send(HostHandoverFetch(part=0))
    assert await rejected(cleo.client.send(ChatSend(text="too late"))) is ErrorCode.CONFLICT
    before = len(room.host.actor.state.participants)
    invite = room.host.invites.create(Role.PARTICIPANT, 600).link
    late = SessionClient(JoinLink.parse(invite), name="Dee", client=CLIENT)
    watcher = Watcher(late)
    room.watchers.append(watcher)
    await asyncio.sleep(0.5)
    assert len(room.host.actor.state.participants) == before
    await owner.client.send(HostHandoverCancel())
    await watcher.next(SessionWelcome)


async def test_what_ended_during_a_handover_that_fell_through_is_told(room: Room) -> None:
    owner, alia, _ = await offered(room)
    key = SealKey().public_b64
    await alia.client.send(HostHandoverAnswer(accept=True, seal_key=key, host_key="k" * 43))
    await alia.client.send(HostHandoverFetch(part=0))
    shells = room.host.shells
    assert shells is not None
    job = await LocalBackend().start("echo built", cwd=room.tmp, env=sandbox_env())
    shells.add("make", job)
    assert await job.wait(5)
    await asyncio.sleep(0.1)
    await owner.client.send(HostHandoverCancel())
    woken = await owner.next(PromptAccepted)
    while woken.via != "job":
        woken = await owner.next(PromptAccepted)
    assert "built" in woken.text


async def test_a_packed_session_gives_out_no_token_the_successor_would_not_know(room: Room) -> None:
    owner, alia, cleo = await offered(room)
    await owner.client.send(AdmissionSet(mode=AdmissionMode.OPEN))
    key = await asyncio.to_thread(load_or_create_host_key, room.tmp / "data_Bob" / "host_key")
    now = datetime.now(UTC)
    ran_out = TokenSigner(key).sign(
        CapabilityClaims(
            room=ROOM,
            participant=person(cleo),
            role=Role.PARTICIPANT,
            iat=now - timedelta(days=2),
            exp=now - timedelta(days=1),
            jti="t_old",
        )
    )
    link = JoinLink.parse(room.host.room_link.link)

    async def back(join: str | None) -> None:
        hello = SessionHello(client=CLIENT, name="Cleo", token=ran_out, join=join, knock=True)
        async with await Wire.open(link.url, room=link.room, key=link.key) as wire:
            await wire.request(hello, token=None)

    await back(link.join)
    await alia.client.send(
        HostHandoverAnswer(accept=True, seal_key=SealKey().public_b64, host_key="k" * 43)
    )
    await alia.client.send(HostHandoverFetch(part=0))
    # By the open room's link, or by the host's yes: either would be a new token.
    assert await rejected(back(link.join)) is ErrorCode.CONFLICT
    assert await rejected(back(None)) is ErrorCode.CONFLICT


async def test_after_a_handover_the_old_key_vouches_for_nobody_new(room: Room) -> None:
    _, alia, cleo = await offered(room)
    old_token = token_of(cleo)
    old = TokenSigner(
        await asyncio.to_thread(load_or_create_host_key, room.tmp / "data_Bob" / "host_key")
    )
    _, serving = await take_over(room, link_for(room, alia), "Alia")
    try:
        now = datetime.now(UTC)
        forged = old.sign(
            CapabilityClaims(
                room=ROOM,
                participant=person(cleo),
                role=Role.PARTICIPANT,
                iat=now,
                exp=now + timedelta(days=1),
                jti="t_forged",
            )
        )
        await until(lambda: cleo.client.projection.state.handovers == 1)
        intruder = SessionClient(
            JoinLink.parse(f"{room.relay.url}/{ROOM}?token={forged}"), name="x", client=CLIENT
        )
        assert await rejected(anext(intruder.events())) is ErrorCode.UNAUTHORIZED
        # Cleo's own token still lets Cleo in, and is swapped for one the new host signed.
        back = await room.watch(f"{room.relay.url}/{ROOM}?token={old_token}", "Cleo")
        assert person(back) == person(cleo)
        assert token_of(back) != old_token
    finally:
        await stop(serving)


async def test_a_takeover_that_fails_can_be_tried_again(room: Room) -> None:
    owner, alia, _ = await offered(room)
    link, settings = link_for(room, alia), room.settings("Alia")
    failed = Takeover(link, settings)
    await failed.receive()
    await failed.abort()
    assert (await owner.next(HostHandoverEnded)).reason is HandoverEnd.CANCELLED
    assert not session_path(settings.data_dir, ROOM).exists()
    await owner.client.send(HostHandoverOffer(participant_id=person(alia)))
    await until(lambda: alia.client.projection.state.handover is not None)
    again = Takeover(link, settings)
    await again.receive()
    await again.abort()


async def test_a_connection_that_drops_on_the_way_does_not_end_a_takeover(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, alia, _ = await offered(room)
    monkeypatch.setattr(takeover, "POLL_S", 0.1)
    send, lost = SessionClient.send, set[str]()

    async def dropping(self: SessionClient, command: Command) -> None:
        await send(self, command)
        # The command arrived, the word that it did was lost with the connection.
        if self is taking._client and command.type not in lost:  # pyright: ignore[reportPrivateUsage]
            lost.add(command.type)
            assert self._wire is not None  # pyright: ignore[reportPrivateUsage]
            await self._wire.close()  # pyright: ignore[reportPrivateUsage]
            raise ConnectionError("connection closed")

    taking = Takeover(link_for(room, alia), room.settings("Alia"))
    monkeypatch.setattr(SessionClient, "send", dropping)
    new_host = await build_host(await taking.receive(), provider=FakeProvider([]))
    room.later.append(new_host)
    await taking.finish(new_host)
    assert lost == {"host.handover_answer", "host.handover_fetch", "host.handover_ready"}


async def test_a_session_is_not_handed_to_an_older_plural(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner, alia, _ = await offered(room)
    monkeypatch.setattr(takeover, "CLIENT", ClientInfo(kind="takeover", version="0.4.14"))
    monkeypatch.setattr(actor, "__version__", "0.4.15")
    with pytest.raises(TakeoverError, match="update Plural on that computer"):
        await Takeover(link_for(room, alia), room.settings("Alia")).receive()
    # Nothing was packed: the host goes on.
    offer = owner.client.projection.state.handover
    assert offer is not None
    assert not offer.accepted


async def test_the_seat_can_be_handed_back(room: Room) -> None:
    owner, alia, _ = await offered(room)
    second, serving = await take_over(room, link_for(room, alia), "Alia")
    try:
        with pytest.raises(HandedAway):
            async with asyncio.timeout(15):
                await room.serving
        await room.host.close()
        boss = await room.watch(second.host_link, "Alia")
        await until(lambda: owner.client.projection.state.handovers == 1)
        bob = person(owner)
        await until(lambda: boss.client.projection.state.participants[bob].connected)
        await boss.client.send(HostHandoverOffer(participant_id=bob))
        await until(lambda: owner.client.projection.state.handover is not None)
        third, again = await take_over(room, link_for(room, owner), "Bob")
        try:
            await until(lambda: boss.client.projection.state.handovers == 2)
            assert third.actor.state.participants[HOST_PARTICIPANT_ID].name == "Bob"
        finally:
            await stop(again)
    finally:
        await stop(serving)


async def test_the_seat_moves_to_another_computer_and_the_room_goes_on(room: Room) -> None:
    owner, alia, cleo = await offered(room)
    old_id = HOST_PARTICIPANT_ID
    alia_id = person(alia)

    taking = Takeover(link_for(room, alia), room.settings("Alia"))
    settings = await taking.receive()
    assert (await owner.next(HostHandoverAccepted)).participant_id == alia_id
    new_host = await build_host(settings, provider=FakeProvider([reply("the second host answers")]))
    room.later.append(new_host)
    await taking.finish(new_host)
    serving = asyncio.create_task(new_host.serve())
    try:
        # The first host finds the relay gave its room away, and stops.
        with pytest.raises(HandedAway):
            async with asyncio.timeout(15):
                await room.serving

        # Everyone still in the room comes back to the same link and finds the same conversation.
        async with asyncio.timeout(15):
            while cleo.client.projection.state.handovers != 1:
                await asyncio.sleep(0.05)
        state = cleo.client.projection.state
        assert state.participants[old_id].name == "Alia"
        assert state.participants[old_id].role is Role.HOST
        assert alia_id not in state.participants
        former = state.participants[taking.manifest.former_host_id]  # type: ignore[union-attr]
        assert (former.name, former.role) == ("Bob", Role.PARTICIPANT)
        # What the first host said stays the first host's; what Cleo asked stays Cleo's.
        said = [(e.kind, e.author_id) for e in state.transcript if e.kind is EntryKind.PROMPT]
        assert said == [(EntryKind.PROMPT, person(cleo))]
        assert any("the first host answers" in e.text for e in state.transcript)

        # Bob is a participant now: his old host token is his, and no longer the host's.
        async with asyncio.timeout(15):
            while owner.client.projection.me is None or owner.client.projection.me.id == old_id:
                await asyncio.sleep(0.05)
        assert owner.client.projection.me.role is Role.PARTICIPANT  # type: ignore[union-attr]

        # Alia is the host: her link opens the host's seat, and her host answers.
        boss = await room.watch(new_host.host_link, "Alia")
        assert boss.client.projection.me is not None
        assert boss.client.projection.me.id == old_id
        await boss.client.send(PromptSubmit(text="say hello"))
        await boss.next(RunEnded)
        assert "the second host answers" in " ".join(
            e.text for e in boss.client.projection.state.transcript
        )
    finally:
        serving.cancel()
        with suppress(asyncio.CancelledError, HandedAway):
            await serving


async def test_a_host_whose_clock_is_minutes_behind_hands_over(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The relay takes the old host's word for two minutes of its own time."""

    class RelayTime(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> datetime:
            return datetime.now(tz) + timedelta(seconds=525)

    _, alia, cleo = await offered(room)
    monkeypatch.setattr(rooms, "datetime", RelayTime)
    heard(room.relay.url, format_datetime(RelayTime.now(UTC), usegmt=True))
    new_host, serving = await take_over(room, link_for(room, alia), "Alia")
    try:
        await until(lambda: cleo.client.projection.state.handovers == 1)
        assert new_host.actor.state.participants[HOST_PARTICIPANT_ID].name == "Alia"
    finally:
        await stop(serving)


async def test_approvers_and_open_admission_stay_with_the_old_host(room: Room) -> None:
    owner, alia, cleo = await offered(room)
    await owner.client.send(HostHandoverCancel())
    await owner.client.send(ApproverSet(participant_id=person(cleo), enabled=True))
    await owner.client.send(AdmissionSet(mode=AdmissionMode.OPEN))
    await owner.client.send(HostHandoverOffer(participant_id=person(alia)))
    await until(lambda: alia.client.projection.state.handover is not None)
    new_host, serving = await take_over(room, link_for(room, alia), "Alia")
    try:
        await until(lambda: cleo.client.projection.state.handovers == 1)
        for state in (new_host.actor.state, cleo.client.projection.state):
            assert state.approvers == ()
            assert state.admission is AdmissionMode.APPROVE
    finally:
        await stop(serving)


async def test_the_new_host_starts_in_the_default_mode_whatever_the_old_one_used(
    room: Room,
) -> None:
    owner, alia, cleo = await offered(room)
    await owner.client.send(HostHandoverCancel())
    await owner.client.send(PermissionModeSet(mode=PermissionMode.DANGER))
    await until(lambda: cleo.client.projection.state.permission_mode is PermissionMode.DANGER)
    await owner.client.send(HostHandoverOffer(participant_id=person(alia)))
    await until(lambda: alia.client.projection.state.handover is not None)
    new_host, serving = await take_over(room, link_for(room, alia), "Alia")
    try:
        await until(lambda: cleo.client.projection.state.handovers == 1)
        await until(lambda: cleo.client.projection.state.permission_mode is PermissionMode.DEFAULT)
        assert new_host.actor.state.permission_mode is PermissionMode.DEFAULT
    finally:
        await stop(serving)


async def test_an_accepted_offer_lasts_while_the_successor_keeps_asking(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Each pause must stay well under the TTL (so a loaded machine cannot expire the offer between
    # two steps) while two pauses together exceed it.
    monkeypatch.setattr("plural.host.actor.OFFER_TTL", timedelta(seconds=3))
    owner = await room.owner()
    alia = await room.guest("Alia")
    await owner.client.send(HostHandoverOffer(participant_id=person(alia)))
    await asyncio.sleep(1.6)
    key = SealKey().public_b64
    await alia.client.send(HostHandoverAnswer(accept=True, seal_key=key, host_key="k" * 43))
    # Each step starts the wait anew: together they outlast the time given to one.
    for part in range(2):
        await asyncio.sleep(1.6)
        await alia.client.send(HostHandoverFetch(part=0))
        assert owner.client.projection.state.handover is not None, part
    # A successor that goes quiet still loses the offer.
    assert (await owner.next(HostHandoverEnded)).reason is HandoverEnd.EXPIRED


async def test_a_successor_stops_asking_once_the_handover_ended(room: Room) -> None:
    owner, alia, _ = await offered(room)
    taking = Takeover(link_for(room, alia), room.settings("Alia"))
    fetch = taking._fetch  # pyright: ignore[reportPrivateUsage]

    async def called_off_first(part: int) -> HostHandoverChunk:
        await owner.client.send(HostHandoverCancel())
        await until(lambda: taking._ended is not None)  # pyright: ignore[reportPrivateUsage]
        return await fetch(part)

    taking._fetch = called_off_first  # type: ignore[method-assign]
    with pytest.raises(TakeoverError, match="the handover ended: cancelled"):
        async with asyncio.timeout(15):
            await taking.receive()
    await taking.abort()


@pytest.mark.parametrize("decline", [False, True])
async def test_an_accepted_handover_can_end_before_a_grant(room: Room, decline: bool) -> None:
    owner, alia, cleo = await offered(room)
    key = "k" * 43
    await alia.client.send(HostHandoverAnswer(accept=True, seal_key=key, host_key=key))
    await owner.next(HostHandoverAccepted)
    # Frozen: what the successor fetches is the whole log, so nothing new starts meanwhile.
    assert await rejected(cleo.client.send(PromptSubmit(text="one more thing"))) is (
        ErrorCode.CONFLICT
    )
    assert await rejected(owner.client.send(PromptSubmit(text="and from me"))) is ErrorCode.CONFLICT
    # The successor can still turn back, and then the host works again.
    await alia.client.send(HostHandoverAnswer(accept=False) if decline else HostHandoverCancel())
    expected = HandoverEnd.DECLINED if decline else HandoverEnd.CANCELLED
    assert (await owner.next(HostHandoverEnded)).reason is expected
    await cleo.client.send(PromptSubmit(text="now it works"))
    await owner.next(RunEnded)


async def test_an_offer_nobody_answers_is_taken_back(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("plural.host.actor.OFFER_TTL", timedelta(milliseconds=300))
    owner = await room.owner()
    alia = await room.guest("Alia")
    await owner.client.send(HostHandoverOffer(participant_id=person(alia)))
    ended = await alia.next(HostHandoverEnded)
    assert ended.reason is HandoverEnd.EXPIRED
    # Alia and Bob are separate connections: wait for Bob's own copy of the event, not just Alia's.
    await owner.next(HostHandoverEnded)
    assert owner.client.projection.state.handover is None


async def test_a_session_without_a_relay_cannot_be_handed_over(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=FakeProvider([])) as local:
        owner = await local.owner()
        alia = await local.guest("Alia")
        offer = HostHandoverOffer(participant_id=person(alia))
        assert await rejected(owner.client.send(offer)) is ErrorCode.CONFLICT


async def test_a_successor_that_never_opens_the_room_leaves_the_host_in_its_seat(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The old host signed its word, and the new host did not come: it takes its seat back."""
    monkeypatch.setattr("plural.host.actor.GRANT_PATIENCE", timedelta(seconds=4))
    owner, alia, cleo = await offered(room)
    sealed, mine = SealKey(), TokenSigner(Ed25519PrivateKey.generate())
    await alia.client.send(
        HostHandoverAnswer(
            accept=True, seal_key=sealed.public_b64, host_key=mine.verifier.public_b64()
        )
    )
    await alia.client.send(HostHandoverFetch(part=0))
    chunk = await alia.next(HostHandoverChunk)
    assert chunk.parts >= 1
    await alia.client.send(HostHandoverReady())
    grant = await alia.next(HostHandoverGrant)
    assert grant.statement
    # A signed grant cannot be revoked locally: the relay can still accept it until it expires.
    for watcher, command in (
        (alia, HostHandoverAnswer(accept=False)),
        (alia, HostHandoverCancel()),
        (owner, HostHandoverCancel()),
    ):
        assert await rejected(watcher.client.send(command)) is ErrorCode.CONFLICT
    assert room.host.actor.state.handover is not None
    assert await rejected(cleo.client.send(PromptSubmit(text="not until the grant expires"))) is (
        ErrorCode.CONFLICT
    )
    # She goes quiet. The old host waits out its patience, then ends the offer and works again.
    ended = await owner.next(HostHandoverEnded)
    assert ended.reason is HandoverEnd.EXPIRED
    assert cleo.client.projection.state.handover is None
    await cleo.client.send(PromptSubmit(text="still here"))
    await owner.next(RunEnded)
    assert not room.serving.done()
