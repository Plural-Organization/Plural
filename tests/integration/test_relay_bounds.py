"""What one connection can make the relay hold or send, and what it does at the limit."""

import asyncio

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from tests.integration.test_relay_limits import alive, closed_with, running_relay
from websockets.asyncio.client import connect

from plural.host.transport.relay_link import MAX_RELAY_MESSAGE_BYTES
from plural.protocol.relay import RelayOpen
from plural.relay.limits import RelayLimits
from plural.relay.rooms import CLOSE_TOO_LARGE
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
