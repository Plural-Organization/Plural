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
from plural.relay.rooms import (
    CLOSE_BAD_OPEN,
    CLOSE_NO_HOST,
    CLOSE_RATE_LIMITED,
    CLOSE_SLOW,
    CLOSE_TOO_LARGE,
)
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


async def close_code_after_messages(socket: ClientConnection) -> int | None:
    """Reads past any messages until the relay closes the socket, and gives its close code."""
    while True:
        try:
            async with asyncio.timeout(5):
                await socket.recv()
        except ConnectionClosed as closed:
            return closed.rcvd.code if closed.rcvd else None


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


async def test_the_budget_counts_bytes_not_characters(monkeypatch: pytest.MonkeyPatch) -> None:
    stall(monkeypatch, "/r_u")
    async with running_relay(RelayLimits(guest_queue_bytes=100_000)) as relay:
        host = await relay.host("r_u")
        await settle(relay, 1)
        guest = await relay.guest("r_u")
        conn = await first_conn(host, guest)
        # 30 000 characters, 60 000 bytes each; the first is being sent, two more are held.
        for _ in range(3):
            await host.send(RelayFrame(conn=conn, data="é" * 30_000).model_dump_json())
        assert await closed_with(guest) == CLOSE_SLOW


async def test_a_close_that_cannot_wait_behind_a_full_queue_says_the_guest_was_slow(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stall(monkeypatch, "/r_w")
    async with running_relay(RelayLimits(guest_queue=2)) as relay:
        host = await relay.host("r_w")
        await settle(relay, 1)
        guest = await relay.guest("r_w")
        conn = await first_conn(host, guest)
        unread = RelayFrame(conn=conn, data="unread").model_dump_json()
        await host.send(unread)
        await asyncio.sleep(0.2)
        # One is being sent, two fill the queue: the close has no room behind them.
        await host.send(unread)
        await host.send(unread)
        await asyncio.sleep(0.2)
        await host.send(RelayClosed(conn=conn).model_dump_json())
        assert await closed_with(guest) == CLOSE_SLOW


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


async def test_a_host_that_sends_too_much_is_closed_and_told_why() -> None:
    limits = RelayLimits(host_bytes_per_second=1, host_burst_bytes=1000)
    async with running_relay(limits) as relay:
        host = await relay.host("r_f")
        await settle(relay, 1)
        for _ in range(10):
            with suppress(ConnectionClosed):
                await host.send(RelayClosed(conn="g_" + "n" * 200).model_dump_json())
        assert await close_code_after_messages(host) == CLOSE_RATE_LIMITED
        assert host.close_reason


async def test_a_busy_host_with_many_small_frames_stays_up() -> None:
    # A reconnecting host replays its queue at once, then streams to many guests.
    async with running_relay(RelayLimits()) as relay:
        host = await relay.host("r_busy")
        await settle(relay, 1)
        closed = RelayClosed(conn="g_nobody").model_dump_json()
        for _ in range(5000):
            await host.send(closed)
        for _ in range(4):
            for _ in range(1000):
                await host.send(closed)
            await asyncio.sleep(0.5)
        assert await alive(host)


async def test_a_host_that_never_opens_is_closed() -> None:
    async with running_relay(RelayLimits(opening_timeout_s=0.3)) as relay:
        silent = await connect(f"ws://{relay.url}/host/r_silent")
        try:
            assert await closed_with(silent, timeout=3) == CLOSE_BAD_OPEN
        finally:
            await silent.close()


async def test_one_address_cannot_hold_many_openings_at_once() -> None:
    limits = RelayLimits(max_openings_per_peer=3, connect_burst=100)
    async with running_relay(limits) as relay:
        waiting = [await connect(f"ws://{relay.url}/host/r_{number}") for number in range(3)]
        refused = await connect(f"ws://{relay.url}/host/r_more")
        try:
            assert await closed_with(refused, timeout=1) == CLOSE_RATE_LIMITED
            assert all([await alive(socket) for socket in waiting])
        finally:
            await refused.close()
            for socket in waiting:
                await socket.close()


async def test_a_preview_request_whose_body_never_comes_is_answered() -> None:
    async with running_relay(RelayLimits(preview_timeout_s=0.3)) as relay:
        await relay.host("r_p")
        await settle(relay, 1)
        address, port = relay.url.split(":")
        reader, writer = await asyncio.open_connection(address, int(port))
        writer.write(
            f"POST /p/r_p/{'a' * 32}/ HTTP/1.1\r\nHost: {relay.url}\r\n"
            "Content-Length: 100\r\n\r\n".encode()
        )
        await writer.drain()
        try:
            async with asyncio.timeout(3):
                status = await reader.readline()
        finally:
            writer.close()
        assert b" 408 " in status


async def test_a_host_with_a_key_that_is_not_a_key_is_told_so() -> None:
    async with running_relay(RelayLimits()) as relay:
        host = await connect(f"ws://{relay.url}/host/r_b")
        await host.send(RelayOpen(room="r_b", public_key="AAAA", proof="AAAA").model_dump_json())
        assert await closed_with(host) == CLOSE_BAD_OPEN


async def test_binary_frames_are_refused() -> None:
    async with running_relay(RelayLimits()) as relay:
        opening = await connect(f"ws://{relay.url}/host/r_x")
        await opening.send(b"\x00")
        assert await closed_with(opening) == CLOSE_BAD_OPEN

        host = await relay.host("r_y")
        await settle(relay, 1)
        guest = await relay.guest("r_y")
        await guest.send(b"\x00")
        assert await closed_with(guest) == CLOSE_BAD_OPEN
        await host.send(b"\x00")
        # It hears that the guest left first.
        assert await close_code_after_messages(host) == CLOSE_BAD_OPEN
