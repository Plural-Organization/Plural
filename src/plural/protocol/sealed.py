"""The handshake that seals a connection between a client and a room's host (ADR 0037).

The client speaks first and says nothing about itself. The host proves its key, and everything
after that, `session.hello` first, travels as `seal.data`."""

from typing import Annotated, Literal

from pydantic import Field, TypeAdapter

from plural.protocol.models import Model
from plural.protocol.remote import Key32

SEAL_VERSION = 1
# How many times a room may change hands before its links have to be made again.
MAX_SUCCESSIONS = 32


class SealHello(Model):
    type: Literal["seal.hello"] = "seal.hello"
    v: Literal[1] = SEAL_VERSION
    ephemeral: Key32


class SealWelcome(Model):
    type: Literal["seal.welcome"] = "seal.welcome"
    ephemeral: Key32
    host_key: Key32
    signature: str = Field(max_length=128)
    # The statements in which each earlier host named the next one (ADR 0019), the oldest first.
    successions: tuple[Annotated[str, Field(max_length=2048)], ...] = Field(
        default=(), max_length=MAX_SUCCESSIONS
    )


class SealData(Model):
    type: Literal["seal.data"] = "seal.data"
    data: str


FromGuest = Annotated[SealHello | SealData, Field(discriminator="type")]
FROM_GUEST: TypeAdapter[FromGuest] = TypeAdapter(FromGuest)
FromHost = Annotated[SealWelcome | SealData, Field(discriminator="type")]
FROM_HOST: TypeAdapter[FromHost] = TypeAdapter(FromHost)
