"""A device with host rights on the host's computer joins as the host (ADR 0039)."""

import asyncio
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

from plural.client.reconnect import JoinLink
from plural.daemon.remote.commands import _for_device  # pyright: ignore[reportPrivateUsage]
from plural.daemon.remote.store import RemoteStore
from plural.host.actor import DEVICE_RECHECK_S
from plural.protocol.codec import encode_command
from plural.protocol.commands import (
    ChatSend,
    DeviceProof,
    InviteCreate,
    ParticipantSetRole,
    PermissionModeSet,
    SessionHello,
    TrustedSet,
)
from plural.protocol.envelope import Envelope, Kind
from plural.protocol.models import HOST_PARTICIPANT_ID, PermissionMode, Role
from plural.protocol.sealed import SealData
from plural.security.device_proof import join_message
from plural.security.tokens import TokenSigner
from tests.doubles import FakeProvider
from tests.e2e.support import CLIENT, running_session
from tests.e2e.test_sealed_host import Sealed, open_for_guests, sealed

PHONE = Ed25519PrivateKey.generate()


def phone_key() -> str:
    return TokenSigner(PHONE).verifier.public_b64()


def proof(client: Sealed, key: Ed25519PrivateKey = PHONE) -> DeviceProof:
    signer = TokenSigner(key)
    signature = signer.prove(join_message(client.met.transcript))
    return DeviceProof(key=signer.verifier.public_b64(), signature=signature)


async def next_envelope(client: Sealed) -> Envelope:
    async with asyncio.timeout(10):
        data = SealData.model_validate_json(await client.socket.recv()).data
    return Envelope.model_validate_json(client.met.channel.open(data))


async def answer(client: Sealed) -> Envelope:
    """The ack of the last command, past the events that came first."""
    while (envelope := await next_envelope(client)).kind is not Kind.ACK:
        pass
    return envelope


async def hello(client: Sealed, device: DeviceProof) -> dict[str, Any]:
    """The welcome's payload, or {"error": code} when the host refused."""
    await client.send(SessionHello(client=CLIENT, name="Phone", device=device))
    while True:
        envelope = await next_envelope(client)
        if envelope.type == "session.welcome":
            await answer(client)
            return dict(envelope.payload)
        if envelope.kind is Kind.ACK and envelope.error is not None:
            return {"error": envelope.error.code}


async def closed(client: Sealed) -> None:
    with suppress(ConnectionClosed):
        while True:
            await client.socket.recv()


@pytest.fixture
def paired(tmp_path: Path) -> RemoteStore:
    store = RemoteStore(tmp_path / "data")
    store.add_device(phone_key(), "iPhone")
    return store


async def test_a_paired_device_is_the_host(tmp_path: Path, paired: RemoteStore) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        async with sealed(link) as phone:
            welcome = await hello(phone, proof(phone))
            assert welcome["participant"]["id"] == HOST_PARTICIPANT_ID
            await phone.send(ChatSend(text="from the phone"), welcome["token"])
            assert (await phone.until("chat.posted")).actor == HOST_PARTICIPANT_ID
        assert paired.load().device(phone_key()).last_seen is not None  # type: ignore[union-attr]


async def test_a_device_needs_no_more_than_the_rooms_address(
    tmp_path: Path, paired: RemoteStore
) -> None:
    # What remote control hands a device: the room and the host's key, no token and no invite.
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        shown = _for_device({"host_link": session.host.host_link})["host_link"]
        assert isinstance(shown, str)
        assert JoinLink.parse(shown).token is None
        async with sealed(shown) as phone:
            welcome = await hello(phone, proof(phone))
            assert welcome["participant"]["id"] == HOST_PARTICIPANT_ID


async def test_a_proof_for_one_connection_is_refused_on_another(
    tmp_path: Path, paired: RemoteStore
) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        async with sealed(link) as first, sealed(link) as second:
            assert "error" in await hello(second, proof(first))


async def test_an_unpaired_or_revoked_device_is_refused(
    tmp_path: Path, paired: RemoteStore
) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        async with sealed(link) as stranger:
            assert "error" in await hello(stranger, proof(stranger, Ed25519PrivateKey.generate()))
        async with sealed(link) as phone:
            welcome = await hello(phone, proof(phone))
            assert paired.revoke("iPhone") is not None
            async with asyncio.timeout(DEVICE_RECHECK_S / 10):
                await closed(phone)
        # Its token alone is worth nothing, even on a connection that never said it is the device.
        async with sealed(link) as thief:
            await thief.send(SessionHello(client=CLIENT, token=welcome["token"]))
            assert (await answer(thief)).error is not None


async def test_a_device_cannot_turn_danger_on(tmp_path: Path, paired: RemoteStore) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        async with sealed(link) as phone:
            token = (await hello(phone, proof(phone)))["token"]
            await phone.send(PermissionModeSet(mode=PermissionMode.DANGER), token)
            assert (await answer(phone)).error.code == "forbidden"  # type: ignore[union-attr]
            await phone.send(TrustedSet(participant_id=HOST_PARTICIPANT_ID, enabled=True), token)
            assert (await answer(phone)).error.code == "forbidden"  # type: ignore[union-attr]
            await phone.send(PermissionModeSet(mode=PermissionMode.ACCEPT_EDITS), token)
            assert (await answer(phone)).error is None


async def test_nobody_is_made_a_second_host(tmp_path: Path, paired: RemoteStore) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        viewer_link = session.host.invites.create(Role.VIEWER, 600).link
        viewer = JoinLink.parse(viewer_link)
        async with sealed(link) as phone, sealed(viewer_link) as guest:
            token = (await hello(phone, proof(phone)))["token"]
            await guest.send(SessionHello(client=CLIENT, name="Guest", invite=viewer.invite))
            welcome = await guest.until("session.welcome")
            guest_id = cast(dict[str, str], welcome.payload["participant"])["id"]
            await phone.send(ParticipantSetRole(participant_id=guest_id, role=Role.HOST), token)
            assert (await answer(phone)).error.code == "invalid"  # type: ignore[union-attr]


async def test_while_danger_is_on_a_device_lets_nobody_write(
    tmp_path: Path, paired: RemoteStore
) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        owner = await session.owner()
        await owner.client.send(PermissionModeSet(mode=PermissionMode.DANGER))
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        viewer_link = session.host.invites.create(Role.VIEWER, 600).link
        viewer = JoinLink.parse(viewer_link)
        async with sealed(link) as phone, sealed(viewer_link) as guest:
            token = (await hello(phone, proof(phone)))["token"]
            await guest.send(SessionHello(client=CLIENT, name="Guest", invite=viewer.invite))
            welcome = await guest.until("session.welcome")
            guest_id = cast(dict[str, str], welcome.payload["participant"])["id"]
            await phone.send(
                ParticipantSetRole(participant_id=guest_id, role=Role.PARTICIPANT), token
            )
            assert (await answer(phone)).error.code == "forbidden"  # type: ignore[union-attr]
            await phone.send(InviteCreate(role=Role.PARTICIPANT), token)
            assert (await answer(phone)).error.code == "forbidden"  # type: ignore[union-attr]
            await phone.send(InviteCreate(role=Role.VIEWER), token)
            assert (await answer(phone)).error is None


async def test_an_expired_web_device_is_refused(tmp_path: Path) -> None:
    store = RemoteStore(tmp_path / "data", clock=lambda: datetime.now(UTC) - timedelta(days=31))
    store.add_device(phone_key(), "iPhone")
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        link = session.host.invites.create(Role.PARTICIPANT, 600).link
        async with sealed(link) as phone:
            assert "error" in await hello(phone, proof(phone))


async def test_a_device_proof_on_a_plain_connection_is_refused(
    tmp_path: Path, paired: RemoteStore
) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider([])) as session:
        await open_for_guests(session.host)
        link = JoinLink.parse(session.host.invites.create(Role.PARTICIPANT, 600).link)
        # Signed over nothing: a plain connection has no handshake to sign.
        device = DeviceProof(key=phone_key(), signature=TokenSigner(PHONE).prove(join_message(b"")))
        command = SessionHello(client=CLIENT, name="Phone", device=device)
        envelope = encode_command(
            command, envelope_id="c_1", room=link.room, ts=datetime.now(UTC), token=None
        )
        async with connect(link.url) as socket:
            await socket.send(envelope.model_dump_json())
            async with asyncio.timeout(10):
                while (
                    reply := Envelope.model_validate_json(await socket.recv())
                ).kind is not Kind.ACK:
                    pass
        assert reply.error is not None
        assert reply.error.code == "unauthorized"
