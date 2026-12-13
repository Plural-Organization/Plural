"""What one connection can make the relay hold or send, and what it does at the limit."""

import asyncio
from contextlib import suppress

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from starlette.websockets import WebSocket
from tests.integration.test_relay_limits import alive, closed_with, running_relay, settle
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from plural.host.transport.relay_link import MAX_RELAY_MESSAGE_BYTES
from plural.protocol.relay import RelayClosed, RelayFrame, RelayOpen
from plural.relay.limits import RelayLimits
from plural.relay.rooms import CLOSE_NO_HOST, CLOSE_RATE_LIMITED, CLOSE_SLOW, CLOSE_TOO_LARGE
from plural.security.tokens import TokenSigner


async def test_a_guest_message_that_would_wrap_too_large_closes_the_guest_not_the_host() -> None:
    async with running_relay(RelayLimits()) as relay:
        signer = TokenSigner(Ed25519PrivateKey.generate())
        host = await connect(f"ws://{relay.url}/host/r_k", max_size=MAX_RELAY_MESSAGE_BYTES)
        await host.send(
            RelayOpen(
                room="r_k", public_key=signer.verifier.public_b64(), proof=signer.prove(b"r_k")
            ).model_dump_json()
        )
        await asyncio.sleep(0.2)
        guest = await connect(f"ws://{relay.url}/r_k", max_size=None)
        # Each control character is six bytes once escaped in the JSON frame.
        await guest.send("\x01" * 1_500_000)
        assert await closed_with(guest) == CLOSE_TOO_LARGE
        assert await alive(host)


def stall(monkeypatch: pytest.MonkeyPatch, path: str) -> None:
    """The relay's sends to the socket at `path` never finish, like a client that stopped reading
    once the buffers between them filled."""
    send_text = WebSocket.send_text

    async def stalled(self: WebSocket, data: str) -> None:
        if self.url.path == path:
            await asyncio.Event().wait()
        await send_text(self, data)

    monkeypatch.setattr(WebSocket, "send_text", stalled)


async def first_conn(host: ClientConnection, guest: ClientConnection) -> str:
    await guest.send("hello")
    return RelayFrame.model_validate_json(await host.recv()).conn


async def heard_by(host: ClientConnection) -> list[str]:
    heard: list[str] = []
    with suppress(TimeoutError):
        async with asyncio.timeout(0.5):
            while True:
                heard.append(str(await host.recv()))
    return heard


async def test_a_guest_the_host_closed_reaches_the_host_no_more(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stall(monkeypatch, "/r_z")
    async with running_relay(RelayLimits()) as relay:
        host = await relay.host("r_z")
        await settle(relay, 1)
        guest = await relay.guest("r_z")
        conn = await first_conn(host, guest)
        await host.send(RelayFrame(conn=conn, data="unread").model_dump_json())
        await host.send(RelayClosed(conn=conn).model_dump_json())
        await asyncio.sleep(0.2)
        with suppress(ConnectionClosed):
            await guest.send("after the close")
        assert not any("after the close" in text for text in await heard_by(host))


async def test_a_guest_is_closed_without_waiting_for_what_it_has_not_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stall(monkeypatch, "/r_q")
    async with running_relay(RelayLimits()) as relay:
        host = await relay.host("r_q")
        await settle(relay, 1)
        guest = await relay.guest("r_q")
        conn = await first_conn(host, guest)
        await host.send(RelayFrame(conn=conn, data="unread").model_dump_json())
        await asyncio.sleep(0.2)
        await host.close()
        assert await closed_with(guest) == CLOSE_NO_HOST


async def test_a_guest_that_does_not_read_is_closed_once_it_holds_too_many_bytes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stall(monkeypatch, "/r_s")
    async with running_relay(RelayLimits(guest_queue_bytes=100_000)) as relay:
        host = await relay.host("r_s")
        await settle(relay, 1)
        guest = await relay.guest("r_s")
        conn = await first_conn(host, guest)
        for _ in range(5):
            await host.send(RelayFrame(conn=conn, data="x" * 50_000).model_dump_json())
        assert await closed_with(guest) == CLOSE_SLOW
        assert await alive(host)


async def test_a_host_that_does_not_read_turns_guests_away_once_it_holds_too_many_bytes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stall(monkeypatch, "/host/r_h")
    async with running_relay(RelayLimits(host_queue_bytes=100_000)) as relay:
        await relay.host("r_h")
        await settle(relay, 1)
        guest = await relay.guest("r_h")
        for _ in range(5):
            with suppress(ConnectionClosed):
                await guest.send("x" * 50_000)
        assert await closed_with(guest) == CLOSE_NO_HOST


async def test_a_host_that_sends_too_fast_is_closed() -> None:
    limits = RelayLimits(host_messages_per_second=0.001, host_burst=5)
    async with running_relay(limits) as relay:
        host = await relay.host("r_f")
        await settle(relay, 1)
        for _ in range(10):
            with suppress(ConnectionClosed):
                await host.send(RelayClosed(conn="g_nobody").model_dump_json())
        assert await closed_with(host) == CLOSE_RATE_LIMITED
