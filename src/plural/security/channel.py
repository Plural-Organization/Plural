"""The sealed channel between a paired device and a computer's daemon (ADR 0020).

Each side makes a key pair for one connection (X25519) and signs the whole handshake with its
long-term Ed25519 key: the computer with its host key, the device with the key it paired. The
shared secret gives one AES-256-GCM key per direction, and the nonce counts the messages, so a
repeated, dropped or reordered one does not open. Web Crypto has every primitive used here, and
`client/src/remote/channel.ts` mirrors this file; shared vectors hold them together."""

import builtins
import hashlib
import hmac
from dataclasses import dataclass
from typing import Final, Literal

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from plural.security.tokens import b64decode, b64encode

PREFIX: Final = "plural-remote:1"
KEY_BYTES: Final = 32
Side = Literal["device", "daemon"]


class ChannelError(Exception):
    pass


@dataclass(frozen=True, slots=True)
class Transcript:
    """Everything both sides must agree on before they trust the channel."""

    machine: str
    device: str
    computer: str
    device_ephemeral: str
    computer_ephemeral: str

    def bytes(self) -> bytes:
        return "\n".join(
            (
                PREFIX,
                self.machine,
                self.device,
                self.computer,
                self.device_ephemeral,
                self.computer_ephemeral,
            )
        ).encode()

    def to_sign(self, side: Side) -> builtins.bytes:
        return f"{PREFIX}:{side}\n".encode() + self.bytes()


class Ephemeral:
    """One connection's key pair. The private half never leaves the process."""

    def __init__(self, key: X25519PrivateKey | None = None) -> None:
        self._key = key or X25519PrivateKey.generate()

    @property
    def public_b64(self) -> str:
        return b64encode(self._key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))

    def shared(self, peer_b64: str) -> bytes:
        try:
            return self._key.exchange(X25519PublicKey.from_public_bytes(b64decode(peer_b64)))
        except ValueError as error:
            raise ChannelError("not a usable public key") from error


class Channel:
    def __init__(self, send_key: bytes, receive_key: bytes) -> None:
        self._send = AESGCM(send_key)
        self._receive = AESGCM(receive_key)
        self._sent = 0
        self._received = 0

    @classmethod
    def derive(cls, shared: bytes, transcript: Transcript, side: Side) -> "Channel":
        up, down = "to-daemon", "to-device"
        sends, receives = (up, down) if side == "device" else (down, up)
        return cls.agreed(shared, transcript.bytes(), prefix=PREFIX, sends=sends, receives=receives)

    @classmethod
    def agreed(
        cls, shared: bytes, transcript: bytes, *, prefix: str, sends: str, receives: str
    ) -> "Channel":
        """One key for each direction, tied to the whole handshake and to what it is for."""
        salt = hashlib.sha256(transcript).digest()

        def key(direction: str) -> bytes:
            info = f"{prefix}:{direction}".encode()
            return HKDF(algorithm=hashes.SHA256(), length=KEY_BYTES, salt=salt, info=info).derive(
                shared
            )

        return cls(key(sends), key(receives))

    def seal(self, text: str) -> str:
        sealed = self._send.encrypt(_nonce(self._sent), text.encode(), None)
        self._sent += 1
        return b64encode(sealed)

    def open(self, data: str) -> str:
        try:
            plain = self._receive.decrypt(_nonce(self._received), b64decode(data), None)
            text = plain.decode()
        except (InvalidTag, ValueError) as error:
            raise ChannelError("the message does not open") from error
        self._received += 1
        return text


def pair_mac(secret: str, transcript: Transcript, name: str) -> str:
    """Ties a pairing request, and the name it asks under, to this handshake and the secret."""
    message = transcript.bytes() + b"\n" + name.encode()
    return b64encode(hmac.new(b64decode(secret), message, hashlib.sha256).digest())


def _nonce(count: int) -> bytes:
    return count.to_bytes(12, "big")
