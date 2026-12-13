"""The sealed channel between a client and a room's host (ADR 0037).

It is the channel of `security/channel.py` with another handshake. Only the host signs: a guest with
a link has no key of its own, and says who it is inside the channel. The prefix is the room's own,
because the host key also signs remote-control handshakes, and a signature made for one must never
pass for the other. `client/src/room-channel.ts` mirrors this file; shared vectors hold them
together."""

import builtins
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Final

from plural.protocol.sealed import SealHello, SealWelcome
from plural.security.channel import Channel, ChannelError, Ephemeral
from plural.security.succession import InvalidSuccession, verify_signed_succession
from plural.security.tokens import TokenSigner, TokenVerifier

PREFIX: Final = "plural-room:1"
TO_HOST: Final = "to-host"
TO_GUEST: Final = "to-guest"
# Sealed and in base64 a message is a third longer, and the relay and the clients take 4 MiB.
MAX_PLAIN_BYTES: Final = 3_100_000


class UnexpectedHost(ChannelError):
    """The other side does hold `key`, but it is not the key this room is known by."""

    def __init__(self, key: str) -> None:
        super().__init__("another computer answered for this room")
        self.key = key


@dataclass(frozen=True, slots=True)
class RoomTranscript:
    """Everything both sides must agree on before they trust the channel."""

    room: str
    host_key: str
    guest_ephemeral: str
    host_ephemeral: str

    def bytes(self) -> bytes:
        return "\n".join(
            (PREFIX, self.room, self.host_key, self.guest_ephemeral, self.host_ephemeral)
        ).encode()

    def to_sign(self) -> builtins.bytes:
        return f"{PREFIX}:host\n".encode() + self.bytes()


def answer(
    hello: SealHello,
    *,
    room: str,
    signer: TokenSigner,
    successions: tuple[str, ...] = (),
    ephemeral: Ephemeral | None = None,
) -> tuple[SealWelcome, Channel]:
    """The host's side: what it answers a client, and the channel they then share."""
    mine = ephemeral or Ephemeral()
    transcript = RoomTranscript(
        room, signer.verifier.public_b64(), hello.ephemeral, mine.public_b64
    )
    channel = Channel.agreed(
        mine.shared(hello.ephemeral),
        transcript.bytes(),
        prefix=PREFIX,
        sends=TO_GUEST,
        receives=TO_HOST,
    )
    welcome = SealWelcome(
        ephemeral=mine.public_b64,
        host_key=transcript.host_key,
        signature=signer.prove(transcript.to_sign()),
        successions=successions,
    )
    return welcome, channel


@dataclass(frozen=True, slots=True)
class Met:
    """The host proved itself. From now on the client knows the room by `host_key` and no other:
    after a handover, the key it knew before belongs to someone who no longer hosts the room."""

    channel: Channel
    host_key: str
    # What a device signs to prove it has host rights on the host's computer (ADR 0039).
    transcript: bytes


class Greeting:
    """The client's side, for one connection: `hello` is sent, `finish` reads the answer."""

    def __init__(self, room: str, expected_key: str, ephemeral: Ephemeral | None = None) -> None:
        self._room = room
        self._expected = expected_key
        self._mine = ephemeral or Ephemeral()

    @property
    def hello(self) -> SealHello:
        return SealHello(ephemeral=self._mine.public_b64)

    def finish(self, welcome: SealWelcome) -> Met:
        """The channel, once the host proved it holds the key this room is known by.

        `UnexpectedHost` is for the person to answer. Any other `ChannelError` is not."""
        transcript = RoomTranscript(
            self._room, welcome.host_key, self._mine.public_b64, welcome.ephemeral
        )
        try:
            holder = TokenVerifier.from_b64(welcome.host_key)
        except ValueError as error:
            raise ChannelError("not a usable public key") from error
        if not holder.verify_proof(transcript.to_sign(), welcome.signature):
            raise ChannelError("the host did not prove its key")
        # Only now: an address that cannot sign for a key must not make a client ask about it.
        if not follows(self._expected, welcome.host_key, self._room, welcome.successions):
            raise UnexpectedHost(welcome.host_key)
        channel = Channel.agreed(
            self._mine.shared(welcome.ephemeral),
            transcript.bytes(),
            prefix=PREFIX,
            sends=TO_HOST,
            receives=TO_GUEST,
        )
        return Met(channel, welcome.host_key, transcript.bytes())


def follows(expected: str, key: str, room: str, successions: Iterable[str]) -> bool:
    """Whether `key` is the expected one, or the one its holder's word leads to (ADR 0019).

    A statement's time limit is for the relay, which moves a room once. It says nothing here: a
    client that was away during the handover reads the statement days later."""
    if expected == key:
        return True
    current = expected
    for statement in successions:
        try:
            claims = verify_signed_succession(statement)
        except InvalidSuccession:
            return False
        if claims.room != room:
            return False
        # Those before the host this client knew are not about it.
        if claims.from_key == current:
            current = claims.to_key
    return current == key
