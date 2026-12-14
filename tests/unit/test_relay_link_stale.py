import asyncio
import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from plural.host.inbox import Inbox
from plural.host.transport.relay_link import RelayLink
from plural.host.transport.sealing import HostSeal
from plural.protocol.envelope import Envelope, Kind
from plural.protocol.relay import RelayFrame
from plural.security.tokens import TokenSigner


class Socket:
    def __init__(self, frames: list[str]) -> None:
        self.sent: list[str] = []
        self._frames = frames

    async def send(self, text: str) -> None:
        self.sent.append(text)

    def __aiter__(self) -> AsyncIterator[str]:
        return self._feed()

    async def _feed(self) -> AsyncIterator[str]:
        for frame in self._frames:
            yield frame
        await asyncio.sleep(0.05)  # lets the writer pump the outbox before the session ends


def frame(conn: str, kind: str) -> str:
    envelope = Envelope(
        id="e_1", kind=Kind.CMD, type=kind, room="r_1", ts=datetime.now(UTC), token="t"
    )
    return RelayFrame(conn=conn, data=envelope.model_dump_json()).model_dump_json()


async def session(frames: list[str]) -> list[dict[str, Any]]:
    link = RelayLink(
        url="wss://relay.localhost",
        seal=HostSeal("r_1", TokenSigner(Ed25519PrivateKey.generate())),
    )
    socket = Socket(frames)
    await link._session(socket, Inbox())  # pyright: ignore[reportPrivateUsage, reportArgumentType]
    return [json.loads(text) for text in socket.sent[1:]]


async def test_a_guest_that_never_said_hello_is_closed_so_it_reconnects() -> None:
    sent = await session([frame("g_1", "chat.send")])
    assert sent == [{"type": "relay.closed", "conn": "g_1"}]


async def test_a_guest_that_says_hello_is_let_in() -> None:
    sent = await session([frame("g_1", "session.hello"), frame("g_1", "chat.send")])
    assert sent == []
