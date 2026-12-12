"""What one client says and is told, sealed when it asked for that (ADR 0037).

A transport gives a `Line` each raw message and sends what it answers. The actor sees envelopes
only, and never learns how they travelled."""

import json
from dataclasses import dataclass, field
from typing import Final, cast

import structlog
from pydantic import ValidationError

from plural.protocol.envelope import Envelope
from plural.protocol.sealed import FROM_GUEST, MAX_SUCCESSIONS, SealData, SealHello
from plural.security.channel import Channel, ChannelError
from plural.security.room_channel import MAX_PLAIN_BYTES, RoomTranscript, answer
from plural.security.tokens import TokenSigner

log = structlog.get_logger(__name__)

# Where a session keeps `HostSeal.successions`. It moves with the session to the next host.
SUCCESSIONS: Final = "successions"


@dataclass(slots=True)
class HostSeal:
    """What a host proves itself with, the same for every connection of its room."""

    room: str
    signer: TokenSigner
    # How the room came to this host's key, for clients that knew it by an earlier one.
    successions: list[str] = field(default_factory=list[str])


class Line:
    """One connection. Its first message says whether it is sealed, and that never changes."""

    def __init__(self, seal: HostSeal) -> None:
        self._seal = seal
        self._channel: Channel | None = None
        self._transcript: bytes | None = None
        self._started = False

    @property
    def sealed(self) -> bool:
        return self._channel is not None

    @property
    def transcript(self) -> bytes | None:
        """What both sides agreed on to seal this connection, which a device signs (ADR 0039)."""
        return self._transcript

    def read(self, raw: str | bytes) -> Envelope | str | None:
        """The envelope that came in, or the text to send back at once, or nothing.

        `ChannelError` ends the connection, and only this one: a message that does not open, or one
        that is not sealed on a sealed connection, means that someone stands in between."""
        kind, self._started = (None, True) if self._started else (_type(raw), True)
        if kind == "seal.hello":
            return self._greet(raw)
        if self._channel is not None:
            return _envelope(self._channel.open(_sealed(raw)))
        if kind == "seal.data":
            raise ChannelError("sealed for a connection this host does not have")
        return _envelope(raw)

    def write(self, envelope: Envelope) -> str | None:
        """The text to send now. Sealed messages are counted, so each one must be sent, in order."""
        text = envelope.model_dump_json()
        if self._channel is None:
            return text
        if len(text.encode()) > MAX_PLAIN_BYTES:
            log.error("seal.message_too_large", type=envelope.type)
            return None
        return SealData(data=self._channel.seal(text)).model_dump_json()

    def _greet(self, raw: str | bytes) -> str:
        try:
            hello = FROM_GUEST.validate_json(raw)
        except ValidationError as error:
            raise ChannelError("not a greeting") from error
        assert isinstance(hello, SealHello)
        welcome, self._channel = answer(
            hello,
            room=self._seal.room,
            signer=self._seal.signer,
            successions=tuple(self._seal.successions[-MAX_SUCCESSIONS:]),
        )
        self._transcript = RoomTranscript(
            self._seal.room, welcome.host_key, hello.ephemeral, welcome.ephemeral
        ).bytes()
        return welcome.model_dump_json()


def _type(raw: str | bytes) -> object:
    try:
        message: object = json.loads(raw)
    except ValueError:
        return None
    return cast("dict[object, object]", message).get("type") if isinstance(message, dict) else None


def _sealed(raw: str | bytes) -> str:
    try:
        return SealData.model_validate_json(raw).data
    except ValidationError as error:
        raise ChannelError("a message that is not sealed") from error


def _envelope(raw: str | bytes) -> Envelope | None:
    try:
        return Envelope.model_validate_json(raw)
    except ValidationError:
        log.warning("transport.malformed_envelope")
        return None
