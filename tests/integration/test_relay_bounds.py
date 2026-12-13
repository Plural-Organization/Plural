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
from plural.relay.rooms import CLOSE_NO_HOST, CLOSE_TOO_LARGE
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
