"""Vectors that hold `client/src/room-channel.ts` to `plural.security.room_channel` (ADR 0037).

Run with `--check` to fail when the committed file is not what the Python side produces."""

import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

from plural.protocol.capability import SuccessionClaims
from plural.security.channel import Ephemeral
from plural.security.device_proof import join_message
from plural.security.room_channel import Greeting, answer
from plural.security.succession import sign_succession
from plural.security.tokens import TokenSigner, b64encode

FIXTURES = Path(__file__).resolve().parents[1] / "client" / "test" / "fixtures"
OUTPUT = FIXTURES / "room-vectors.json"

ROOM = "r_01M9VECT0R5"
GUEST_EPHEMERAL = bytes(range(64, 96))
HOST_EPHEMERAL = bytes(range(96, 128))
TO_HOST = ('{"type":"session.hello","payload":{"token":"secret"}}', "второе сообщение")
TO_GUEST = ('{"type":"session.welcome"}', "ответ 😀")
# Long past: a client reads a statement whenever it comes back.
HANDED_OVER = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)


def signer(number: int) -> TokenSigner:
    return TokenSigner(Ed25519PrivateKey.from_private_bytes(bytes([number]) * 32))


def key(of: TokenSigner) -> str:
    return of.verifier.public_b64()


def handed(
    old: TokenSigner, new: TokenSigner, *, room: str = ROOM, by: TokenSigner | None = None
) -> str:
    claims = SuccessionClaims(
        room=room,
        from_key=key(old),
        to_key=key(new),
        last_seq=7,
        iat=HANDED_OVER,
        exp=HANDED_OVER + timedelta(minutes=2),
    )
    return sign_succession(by or old, claims)


def trust() -> list[dict[str, Any]]:
    """Which host a client takes for the one it knows, case by case, for both languages."""
    first, second, third, stranger = (signer(number) for number in (1, 2, 3, 9))
    chain = [handed(first, second), handed(second, third)]

    def case(
        name: str, expected: TokenSigner, shown: TokenSigner, words: list[str], follows: bool
    ) -> dict[str, Any]:
        return {
            "name": name,
            "expected": key(expected),
            "key": key(shown),
            "successions": words,
            "follows": follows,
        }

    return [
        case("the key it knows", first, first, [], True),
        case("another key", first, stranger, [], False),
        case("handed over twice", first, third, chain, True),
        case("known since the second host", second, third, chain, True),
        case("back at the first host", first, first, [*chain, handed(third, first)], True),
        case("a step is missing", first, third, chain[1:], False),
        case("the chain leads to someone else", first, stranger, chain, False),
        case("the new host is an older one", third, first, chain, False),
        case(
            "for another room",
            first,
            second,
            [handed(first, second, room="r_01M9AN0THER")],
            False,
        ),
        case(
            "signed by the new host", first, stranger, [handed(first, stranger, by=stranger)], False
        ),
        case("not a statement", first, second, ["nonsense"], False),
    ]


def render() -> str:
    host = signer(2)
    greeting = Greeting(
        ROOM, key(host), Ephemeral(X25519PrivateKey.from_private_bytes(GUEST_EPHEMERAL))
    )
    welcome, at_host = answer(
        greeting.hello,
        room=ROOM,
        signer=host,
        successions=(handed(signer(1), host),),
        ephemeral=Ephemeral(X25519PrivateKey.from_private_bytes(HOST_EPHEMERAL)),
    )
    met = greeting.finish(welcome)
    at_guest = met.channel
    device = signer(9)
    document: dict[str, Any] = {
        "room": ROOM,
        "host_key": key(host),
        "earlier_host_key": key(signer(1)),
        "guest_ephemeral_private": b64encode(GUEST_EPHEMERAL),
        "hello": greeting.hello.model_dump(mode="json"),
        "welcome": welcome.model_dump(mode="json"),
        "to_host": [{"plain": text, "sealed": at_guest.seal(text)} for text in TO_HOST],
        "to_guest": [{"plain": text, "sealed": at_host.seal(text)} for text in TO_GUEST],
        "trust": trust(),
        # A paired device's proof on this connection (ADR 0039), and the key that made it.
        "device": {
            "private": b64encode(bytes([9]) * 32),
            "key": key(device),
            "transcript": b64encode(met.transcript),
            "signature": device.prove(join_message(met.transcript)),
        },
    }
    return json.dumps(document, indent=2, ensure_ascii=False) + "\n"


def main() -> None:
    text = render()
    if "--check" in sys.argv:
        if not OUTPUT.exists() or OUTPUT.read_text(encoding="utf-8") != text:
            sys.exit(f"{OUTPUT} is stale: run python scripts/gen_room_vectors.py")
        return
    OUTPUT.write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
