"""Controlling a computer from another device through a relay (ADR 0020).

Three layers of messages. The relay reads only the first: who each side is, so that it joins a
browser to a computer of the same account. The second is the handshake between the browser and the
computer's daemon, and everything after it travels sealed, as the third."""

import base64
import hashlib
import json
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, JsonValue, TypeAdapter

from plural.protocol.models import Model

REMOTE_VERSION = 1


def _canonical_key(value: str) -> str:
    """A 32-byte key in the one spelling it has, since keys are compared as text."""
    raw = base64.urlsafe_b64decode(value + "=")
    if base64.urlsafe_b64encode(raw).decode().rstrip("=") != value:
        raise ValueError("not a key in canonical base64url")
    return value


# 43 characters of base64url without padding: exactly 32 bytes.
Key32 = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$"), AfterValidator(_canonical_key)]


def machine_id(key: str) -> str:
    """A computer's id, from its public key: the same one the accounts service gives it."""
    raw = base64.urlsafe_b64decode(key + "=" * (-len(key) % 4))
    return f"m_{hashlib.sha256(raw).hexdigest()[:16]}"


def pairing_fragment(*, machine: str, key: str, secret: str, relay: str, name: str) -> str:
    """What a pairing link carries after `#`, which a browser never sends to a server. The web
    client reads it (`client/src/remote/computer.ts`)."""
    body = {"machine": machine, "key": key, "secret": secret, "relay": relay, "name": name}
    encoded = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    return "#pair=" + base64.urlsafe_b64encode(encoded).decode().rstrip("=")


def computer_challenge_message(machine: str, nonce: str) -> bytes:
    """What a computer signs to open its channel on a relay."""
    return f"plural-computer:{machine}:{nonce}".encode()


# --- between each side and the relay ---


class ComputerChallenge(Model):
    type: Literal["computer.challenge"] = "computer.challenge"
    nonce: str


class ComputerOpen(Model):
    type: Literal["computer.open"] = "computer.open"
    key: str = Field(max_length=64)
    certificate: str = Field(max_length=2048)
    signature: str = Field(max_length=128)


class ComputerConnect(Model):
    type: Literal["computer.connect"] = "computer.connect"
    ticket: str = Field(max_length=2048)


class ComputerReady(Model):
    type: Literal["computer.ready"] = "computer.ready"


# --- the handshake, between the device and the daemon ---


class RemoteHello(Model):
    type: Literal["remote.hello"] = "remote.hello"
    v: int = REMOTE_VERSION
    device: Key32
    ephemeral: Key32


class RemoteWelcome(Model):
    type: Literal["remote.welcome"] = "remote.welcome"
    ephemeral: str
    signature: str


class PairProof(Model):
    """Shows the device read the one-time secret off the computer's screen."""

    name: str = Field(min_length=1, max_length=60)
    mac: str = Field(max_length=64)


class RemoteProof(Model):
    type: Literal["remote.proof"] = "remote.proof"
    signature: str = Field(max_length=128)
    pair: PairProof | None = None


class RemoteSealed(Model):
    type: Literal["remote.sealed"] = "remote.sealed"
    data: str


FromDevice = Annotated[RemoteHello | RemoteProof | RemoteSealed, Field(discriminator="type")]
FROM_DEVICE: TypeAdapter[FromDevice] = TypeAdapter(FromDevice)


# --- inside a sealed message ---


class RemoteAccepted(Model):
    type: Literal["accepted"] = "accepted"
    computer: str
    version: str


class RemoteRefused(Model):
    type: Literal["refused"] = "refused"
    code: str
    message: str


class RemoteRequest(Model):
    type: Literal["request"] = "request"
    id: str = Field(max_length=64)
    op: str = Field(max_length=64)
    args: dict[str, JsonValue] = Field(default_factory=dict[str, JsonValue])


class RemoteError(Model):
    code: str
    message: str


class RemoteResponse(Model):
    type: Literal["response"] = "response"
    id: str
    result: JsonValue = None
    error: RemoteError | None = None
