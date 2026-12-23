"""Someone who comes into a shared room through the hub (ADR 0025), on a real host and the fake
hub."""

import asyncio
import json
import secrets
import time
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from test_host_flow import CLIENT, MemoryConnection, eventually, send
from test_hub_host import OWNER, ROOM, Hub, serving, sign_in

from plural.host.account import AccountStore
from plural.host.bootstrap import Host, build_host
from plural.host.config import HostSettings
from plural.host.hub import HubClient, HubRefused, HubUnreachable, public_address
from plural.host.hub_admission import HubAdmission, HubAnswer
from plural.host.inbox import Disconnected, HubAnswered, HubSweep, Incoming
from plural.protocol.commands import (
    BriefingRequest,
    BriefingSharingSet,
    ChatSend,
    HostHandoverOffer,
    HubProof,
    ParticipantRevoke,
    ParticipantSetRole,
    PermissionModeSet,
    PreviewOpen,
    PreviewSet,
    SessionHello,
)
from plural.protocol.envelope import ErrorCode, ErrorInfo
from plural.protocol.events import (
    BriefingRequested,
    BriefingResolved,
    PreviewChanged,
    PreviewOpened,
    SessionWelcome,
)
from plural.protocol.hub import RoomStatus, SharedRoomPublish
from plural.protocol.models import BriefingSharing, PermissionMode, Role
from plural.security.identity import Identity, build_hub_proof

RELAY = "wss://relay.localtest.me"
URL = f"{RELAY}/{ROOM}"
MEMBER = "p_hub_a_mem"


class Shared:
    """A host showing its room on the fake hub, in an organization with two other members."""

    def __init__(self, hub: Hub, tmp_path: Path) -> None:
        self.hub = hub
        self.tmp_path = tmp_path
        self.host: Host
        self._task: asyncio.Task[None]
        self._connections = 0

    async def start(self, *, relay_url: str = RELAY, private: bool = False) -> None:
        workspace = self.tmp_path / "ws"
        workspace.mkdir(exist_ok=True)
        settings = HostSettings(
            workspace=workspace,
            data_dir=self.tmp_path / "data",
            room=ROOM,
            channel=None if private else self.hub.channel,
            relay_url=relay_url,
        )
        self.host = await build_host(settings)
        if self.host.shown is not None:
            await self.host.shown.step()
        self._task = asyncio.create_task(self.host.actor.run())

    async def stop(self) -> None:
        self._task.cancel()
        with suppress(asyncio.CancelledError):
            await self._task
        await self.host.close()

    def connection(self) -> MemoryConnection:
        self._connections += 1
        return MemoryConnection(f"c_{self._connections}")

    async def answered(self, connection: MemoryConnection, envelope_id: str) -> ErrorInfo | None:
        await eventually(lambda: connection.ack_for(envelope_id), timeout=10)
        ack = connection.ack_for(envelope_id)
        assert ack is not None
        return ack.error

    async def hello(self, connection: MemoryConnection, hello: SessionHello) -> ErrorInfo | None:
        """Says hello: nothing when let in, with the connection ready for commands."""
        envelope = connection.command(hello)
        self.host.inbox.put(Incoming(connection, envelope))
        error = await self.answered(connection, envelope.id)
        if error is None and (welcome := connection.first(SessionWelcome)) is not None:
            connection.token = welcome.token
        return error

    async def do(self, connection: MemoryConnection, command: Any) -> ErrorInfo | None:
        return await self.answered(connection, send(self.host, connection, command))

    async def owner(self) -> MemoryConnection:
        connection = self.connection()
        hello = SessionHello(client=CLIENT, token=self.host.host_token)
        assert await self.hello(connection, hello) is None
        return connection

    def holder(self, account: str) -> Identity:
        return Identity.load_or_create(self.tmp_path / f"{account}_key")

    def room_pass(self, account: str, room: str = ROOM) -> str:
        reply = self.hub.direct.post(
            f"/v1/channels/{self.hub.channel}/rooms/{room}/pass",
            headers={"x-plural-fake-account": account},
            json={"key": self.holder(account).public_b64},
        )
        assert reply.status_code == 200, reply.text
        return reply.json()["room_pass"]

    def proof(
        self, account: str, *, room_pass: str | None = None, url: str = URL, signer: str = ""
    ) -> HubProof:
        return build_hub_proof(
            self.holder(signer or account),
            room_pass or self.room_pass(account),
            url,
            ROOM,
            timestamp=int(time.time()),
            nonce=secrets.token_hex(8),
        )

    async def join(self, proof: HubProof) -> tuple[MemoryConnection, ErrorInfo | None]:
        # The accounts key is read in the background as the host starts.
        async with asyncio.timeout(10):
            while True:
                connection = self.connection()
                hello = SessionHello(client=CLIENT, name="not this one", hub=proof)
                error = await self.hello(connection, hello)
                if error is None or "cannot check passes yet" not in error.message:
                    return connection, error
                await asyncio.sleep(0.02)

    async def member(self, account: str = "a_mem") -> MemoryConnection:
        connection, error = await self.join(self.proof(account))
        assert error is None, error
        return connection

    async def back(self, token: str | None) -> tuple[MemoryConnection, ErrorInfo | None]:
        connection = self.connection()
        return connection, await self.hello(connection, SessionHello(client=CLIENT, token=token))

    async def guest(self, role: Role = Role.PARTICIPANT) -> MemoryConnection:
        connection = self.connection()
        invite = self.host.invites.create(role, 600)
        hello = SessionHello(client=CLIENT, invite=invite.code, name="guest")
        assert await self.hello(connection, hello) is None
        return connection

    def remove_from_organization(self, account: str) -> None:
        path = f"/v1/orgs/{self.hub.org}/members/{account}"
        assert self.hub.direct.delete(path, headers=OWNER).status_code == 204

    def make_private(self) -> None:
        path = f"/v1/channels/{self.hub.channel}/rooms/{ROOM}"
        assert self.hub.direct.delete(path, headers=OWNER).status_code == 204

    def people(self) -> set[str]:
        return set(self.host.actor.state.participants)


@asynccontextmanager
async def sharing(tmp_path: Path, ahead: timedelta = timedelta(0)) -> AsyncGenerator[Shared]:
    with serving(relays=(RELAY,), ahead=ahead) as hub:
        sign_in(tmp_path / "data", hub.url)
        invite = hub.direct.post(
            f"/v1/orgs/{hub.org}/invites", headers=OWNER, json={"max_uses": 10}
        ).json()["code"]
        for account, name in (("a_mem", "Mem"), ("a_two", "Two")):
            joined = hub.direct.post(
                f"/v1/invites/{invite}/accept",
                headers={"x-plural-fake-account": account},
                json={"name": name},
            )
            assert joined.status_code == 200, joined.text
        room = Shared(hub, tmp_path)
        await room.start()
        try:
            yield room
        finally:
            await room.stop()


@pytest.fixture
async def shared(tmp_path: Path) -> AsyncIterator[Shared]:
    async with sharing(tmp_path) as room:
        yield room


async def test_a_member_comes_in_as_a_viewer_without_waiting(shared: Shared) -> None:
    assert shared.hub.rooms()[0]["url"] == URL
    first = await shared.member()
    welcome = first.first(SessionWelcome)
    assert welcome is not None
    assert (welcome.participant.id, welcome.participant.name) == (MEMBER, "Mem")
    assert welcome.participant.role is Role.VIEWER

    refused = await shared.do(first, ChatSend(text="hello"))
    assert refused is not None
    assert refused.code is ErrorCode.FORBIDDEN

    second = await shared.member()
    assert second.first(SessionWelcome) is not None
    assert len(shared.people()) == 2, "the host and one person on two devices"

    # Back with a token: asked about again, and still the same person.
    again, error = await shared.back(first.token)
    assert error is None
    assert again.first(SessionWelcome) is not None


async def test_a_stranger_and_a_replayed_or_foreign_pass_do_not_get_in(shared: Shared) -> None:
    stranger = shared.hub.direct.post(
        f"/v1/channels/{shared.hub.channel}/rooms/{ROOM}/pass",
        headers={"x-plural-fake-account": "a_out"},
        json={"key": shared.holder("a_out").public_b64},
    )
    assert stranger.status_code == 404

    used = shared.proof("a_mem")
    assert (await shared.join(used))[1] is None
    replayed = (await shared.join(used))[1]
    assert replayed is not None
    assert "already used" in replayed.message

    # Another room of the same channel, with a pass of its own.
    other = f"/v1/channels/{shared.hub.channel}/rooms/r_other"
    client = HubClient(AccountStore(shared.tmp_path / "data"))
    publication = SharedRoomPublish(
        host_machine=client.machine, status=RoomStatus.IDLE, url=f"{RELAY}/r_other"
    )
    await client.request("PUT", other, publication)

    body, _, signature = shared.room_pass("a_two").partition(".")
    wrong: list[HubProof] = [
        shared.proof("a_two", room_pass=shared.room_pass("a_two", "r_other")),
        # Someone else's pass, signed with their own key.
        shared.proof("a_two", signer="a_thief"),
        shared.proof("a_two", url=f"wss://elsewhere.test/{ROOM}"),
        shared.proof("a_two", room_pass=f"{body}.{signature[::-1]}"),
    ]
    for proof in wrong:
        error = (await shared.join(proof))[1]
        assert error is not None
        assert error.code is ErrorCode.UNAUTHORIZED, error
    assert shared.people() == {"p_host", MEMBER}


async def test_someone_removed_from_the_organization_is_disconnected(shared: Shared) -> None:
    member = await shared.member()
    stays = await shared.member("a_two")
    token = member.token
    shared.remove_from_organization("a_mem")

    shared.host.inbox.put(HubSweep())
    await eventually(lambda: member.closed, timeout=10)
    assert stays.closed is None
    assert MEMBER not in shared.people()
    error = (await shared.back(token))[1]
    assert error is not None
    assert error.code is ErrorCode.UNAUTHORIZED


async def test_a_removed_member_does_not_come_back_with_their_token(shared: Shared) -> None:
    member = await shared.member()
    shared.host.inbox.put(Disconnected(member))
    shared.remove_from_organization("a_mem")

    again, error = await shared.back(member.token)
    assert error is not None
    assert error.code is ErrorCode.UNAUTHORIZED
    assert again.first(SessionWelcome) is None, "nothing of the room reaches them"


async def test_a_room_in_a_channel_is_not_handed_over(shared: Shared) -> None:
    """The hub knows it by its owner's account: under a new host it would take in nobody."""
    owner = await shared.owner()
    alia = await shared.guest()
    welcome = alia.first(SessionWelcome)
    assert welcome is not None
    offer = HostHandoverOffer(participant_id=welcome.participant.id)
    refused = await shared.do(owner, offer)
    assert refused is not None
    assert (refused.code, "stop sharing it there first" in refused.message) == (
        ErrorCode.CONFLICT,
        True,
    )


async def test_a_room_made_private_keeps_nobody_who_came_through_the_hub(shared: Shared) -> None:
    owner = await shared.owner()
    guest = await shared.guest()
    member = await shared.member()
    writer = ParticipantSetRole(participant_id=MEMBER, role=Role.PARTICIPANT)
    assert await shared.do(owner, writer) is None

    shared.make_private()
    shared.host.inbox.put(HubSweep())
    await eventually(lambda: member.closed, timeout=10)
    assert MEMBER not in shared.people()
    assert guest.closed is None, "someone invited by link stays"
    assert len(shared.people()) == 2


async def test_a_host_that_resumes_privately_drops_those_who_came_through_the_hub(
    shared: Shared,
) -> None:
    await shared.member()
    await shared.host.store.set_meta("hub_channel", "")
    await shared.stop()

    await shared.start(private=True)
    assert shared.host.shown is None
    assert MEMBER not in shared.people()
    error = (await shared.join(shared.proof("a_mem")))[1]
    assert error is not None
    assert error.code is ErrorCode.FORBIDDEN


async def test_the_preview_opens_with_writing_and_closes_with_it(shared: Shared) -> None:
    owner = await shared.owner()
    member = await shared.member()
    assert await shared.do(owner, PreviewSet(port=5999)) is None
    changed = member.first(PreviewChanged)
    assert changed is not None
    assert changed.preview is not None
    asked = PreviewOpen(preview_id=changed.preview.id)

    refused = await shared.do(member, asked)
    assert refused is not None
    assert refused.code is ErrorCode.FORBIDDEN
    assert member.first(PreviewOpened) is None
    viewer = await shared.guest(Role.VIEWER)
    assert await shared.do(viewer, asked) is None, "a viewer invited by link has it as before"

    to_writer = ParticipantSetRole(participant_id=MEMBER, role=Role.PARTICIPANT)
    assert await shared.do(owner, to_writer) is None
    assert await shared.do(member, asked) is None
    opened = member.first(PreviewOpened)
    assert opened is not None

    async def status() -> int:
        reply = await shared.host.actor.preview.handle("GET", f"/{opened.path}", [], b"")
        return reply.status

    assert await status() != 404
    to_viewer = ParticipantSetRole(participant_id=MEMBER, role=Role.VIEWER)
    assert await shared.do(owner, to_viewer) is None
    assert await status() == 404


async def test_a_briefing_waits_for_the_host_even_when_the_team_gets_them(shared: Shared) -> None:
    owner = await shared.owner()
    member = await shared.member()
    sharing = BriefingSharingSet(mode=BriefingSharing.ORGANIZATION)
    assert await shared.do(owner, sharing) is None

    guest = await shared.guest()
    assert await shared.do(guest, BriefingRequest()) is None
    await eventually(lambda: owner.first(BriefingResolved))

    to_writer = ParticipantSetRole(participant_id=MEMBER, role=Role.PARTICIPANT)
    assert await shared.do(owner, to_writer) is None
    assert await shared.do(member, BriefingRequest()) is None
    waiting = list(shared.host.actor.state.briefing_requests.values())
    assert [ask.participant_id for ask in waiting] == [MEMBER]
    assert any(
        isinstance(event, BriefingRequested) and event.request.participant_id == MEMBER
        for event in owner.events()
    )


async def test_someone_the_host_removed_stays_out(shared: Shared) -> None:
    owner = await shared.owner()
    await shared.member()
    assert await shared.do(owner, ParticipantRevoke(participant_id=MEMBER)) is None
    error = (await shared.join(shared.proof("a_mem")))[1]
    assert error is not None
    assert error.code is ErrorCode.FORBIDDEN

    await shared.stop()
    await shared.start()
    error = (await shared.join(shared.proof("a_mem")))[1]
    assert error is not None, "the ban is kept with the session"
    assert error.code is ErrorCode.FORBIDDEN


async def test_after_the_grace_people_are_parted_but_keep_their_place(shared: Shared) -> None:
    owner = await shared.owner()
    member = await shared.member()
    shared.host.inbox.put(HubAnswered(frozenset({"a_mem"}), HubAnswer(patient=True)))
    assert await shared.do(owner, BriefingSharingSet(mode=BriefingSharing.OFF)) is None
    assert member.closed is None

    shared.host.inbox.put(HubAnswered(frozenset({"a_mem"}), HubAnswer()))
    await eventually(lambda: member.closed)
    assert not shared.host.actor.state.participants[MEMBER].connected
    assert (await shared.back(member.token))[1] is None, "the hub answers again"


class Clock:
    def __init__(self) -> None:
        self.current = datetime(2026, 11, 9, tzinfo=UTC)

    def now(self) -> datetime:
        return self.current


class Answers:
    machine = "m_dev"

    def __init__(self) -> None:
        self.error: Exception | None = None

    async def request(self, method: str, path: str, body: object) -> bytes:
        if self.error is not None:
            raise self.error
        return b'{"accounts": ["a_mem"]}'


class NoKey:
    verifier = None

    def start(self) -> None: ...
    async def stop(self) -> None: ...
    def suspect(self) -> None: ...


async def test_a_silent_hub_is_waited_out_only_after_it_has_answered() -> None:
    hub, clock = Answers(), Clock()
    admission = HubAdmission(
        room=ROOM,
        channel=lambda: "ch_one",
        client=hub,
        key=NoKey(),  # pyright: ignore[reportArgumentType]
        clock=clock,
        urls=(URL,),
        spacing_s=0,
    )
    accounts = frozenset({"a_mem", "a_two"})

    hub.error = HubUnreachable("offline")
    assert await admission.ask(accounts) == HubAnswer(), "never heard from: nobody comes in"

    hub.error = None
    assert await admission.ask(accounts) == HubAnswer(allowed=frozenset({"a_mem"}))

    hub.error = HubRefused(429, "slow_down", "later")
    assert await admission.ask(accounts) == HubAnswer(patient=True)
    clock.current += timedelta(minutes=5)
    assert await admission.ask(accounts) == HubAnswer(patient=True)
    clock.current += timedelta(seconds=1)
    assert await admission.ask(accounts) == HubAnswer()

    for code in ("not_found", "wrong_machine", "room_archived", "channel_archived"):
        hub.error = HubRefused(409, code, "no")
        assert await admission.ask(accounts) == HubAnswer(gone=True), code


@pytest.mark.parametrize(
    "url",
    [
        "ws://127.0.0.1:7777/r_one",
        "ws://localhost:7777/r_one",
        "ws://192.168.1.20:8787/r_one",
        "ws://10.0.0.2/r_one",
        "ws://[::1]:8787/r_one",
        "wss://studio.local/r_one",
        "wss://mybox/r_one",
        "https://relay.test/r_one",
        "wss://relay.test/r_one?token=t",
    ],
)
def test_an_address_only_this_computer_or_its_network_has_is_not_published(url: str) -> None:
    assert public_address(url) is None
    assert public_address(URL) == URL


async def test_a_room_on_a_relay_the_hub_does_not_know_is_shown_without_an_address(
    shared: Shared,
) -> None:
    await shared.stop()
    await shared.start(relay_url="wss://other.localtest.me")
    [shown] = shared.hub.rooms()
    assert shown["url"] is None, "the old address is cleared too"

    await shared.stop()
    await shared.start(relay_url=RELAY)
    assert shared.hub.rooms()[0]["url"] == URL


async def test_who_the_host_lets_write_writes_in_its_other_rooms_of_the_channel(
    shared: Shared,
) -> None:
    owner = await shared.owner()
    await shared.member()
    writers = shared.tmp_path / "data" / "hub_writers.json"
    channel = shared.hub.channel
    to_writer = ParticipantSetRole(participant_id=MEMBER, role=Role.PARTICIPANT)
    assert await shared.do(owner, to_writer) is None
    assert json.loads(writers.read_text()) == {channel: ["a_mem"]}
    to_viewer = ParticipantSetRole(participant_id=MEMBER, role=Role.VIEWER)
    assert await shared.do(owner, to_viewer) is None
    assert json.loads(writers.read_text()) == {}

    async def role_on_arrival() -> Role:
        welcome = (await shared.member()).first(SessionWelcome)
        assert welcome is not None
        return welcome.participant.role

    # Let in to write in another channel, or by 0.4.7's list for the whole computer: not here.
    writers.write_text(json.dumps({"ch_other": ["a_mem"]}))
    assert await role_on_arrival() is Role.VIEWER
    writers.write_text('["a_mem"]')
    assert await role_on_arrival() is Role.VIEWER

    # Another room of this channel let them write: here they write from their next arrival.
    writers.write_text(json.dumps({channel: ["a_mem"]}))
    assert await role_on_arrival() is Role.PARTICIPANT


async def test_nobody_is_let_write_on_their_own_into_a_room_in_danger(shared: Shared) -> None:
    owner = await shared.owner()
    assert await shared.do(owner, PermissionModeSet(mode=PermissionMode.DANGER)) is None
    writers = shared.tmp_path / "data" / "hub_writers.json"
    writers.write_text(json.dumps({shared.hub.channel: ["a_mem"]}))
    welcome = (await shared.member()).first(SessionWelcome)
    assert welcome is not None
    assert welcome.participant.role is Role.VIEWER
