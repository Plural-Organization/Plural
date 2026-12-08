import hashlib
from pathlib import Path
from typing import NamedTuple, Self
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    PublicFormat,
)

from plural.protocol.commands import HubProof
from plural.security.keys import load_or_create_host_key
from plural.security.tokens import b64decode, b64encode

AUTH_SCHEME = "Plural"


class InvalidRequest(Exception):
    pass


def public_b64(key: Ed25519PublicKey) -> str:
    return b64encode(key.public_bytes(Encoding.Raw, PublicFormat.Raw))


def member_id(key_b64: str) -> str:
    return f"m_{hashlib.sha256(b64decode(key_b64)).hexdigest()[:16]}"


class Identity:
    def __init__(self, key: Ed25519PrivateKey) -> None:
        self._key = key

    @classmethod
    def load_or_create(cls, path: Path) -> Self:
        return cls(load_or_create_host_key(path))

    @property
    def public_b64(self) -> str:
        return public_b64(self._key.public_key())

    @property
    def member_id(self) -> str:
        return member_id(self.public_b64)

    def sign(self, message: bytes) -> str:
        return b64encode(self._key.sign(message))


def verify_signature(key_b64: str, message: bytes, signature: str) -> bool:
    try:
        Ed25519PublicKey.from_public_bytes(b64decode(key_b64)).verify(b64decode(signature), message)
    except (ValueError, InvalidSignature):
        return False
    return True


class SignedRequest(NamedTuple):
    certificate: str
    timestamp: int
    nonce: str
    signature: str


def request_message(method: str, path: str, body: bytes, timestamp: int, nonce: str) -> bytes:
    digest = hashlib.sha256(body).hexdigest()
    return f"{method.upper()}\n{path}\n{timestamp}\n{nonce}\n{digest}".encode()


def authorization(
    identity: Identity,
    certificate: str,
    method: str,
    path: str,
    body: bytes,
    *,
    timestamp: int,
    nonce: str,
) -> str:
    signature = identity.sign(request_message(method, path, body, timestamp, nonce))
    return f"{AUTH_SCHEME} cert={certificate} ts={timestamp} nonce={nonce} sig={signature}"


def parse_authorization(header: str | None) -> SignedRequest:
    if header is None or not header.startswith(f"{AUTH_SCHEME} "):
        raise InvalidRequest("this needs a signed request")
    fields = dict(
        part.split("=", 1) for part in header[len(AUTH_SCHEME) + 1 :].split(" ") if "=" in part
    )
    try:
        return SignedRequest(
            certificate=fields["cert"],
            timestamp=int(fields["ts"]),
            nonce=fields["nonce"],
            signature=fields["sig"],
        )
    except (KeyError, ValueError) as error:
        raise InvalidRequest("malformed authorization") from error


def normalize_url(url: str) -> str:
    parts = urlsplit(url.strip())
    port = parts.port
    default = {"ws": 80, "wss": 443, "http": 80, "https": 443}.get(parts.scheme)
    host = (parts.hostname or "").lower()
    netloc = host if port is None or port == default else f"{host}:{port}"
    return f"{parts.scheme.lower()}://{netloc}{parts.path.rstrip('/')}"


def room_join_message(url: str, room: str, timestamp: int, nonce: str) -> bytes:
    return f"plural-room-join\n{url}\n{room}\n{timestamp}\n{nonce}".encode()


def build_hub_proof(
    holder: Identity,
    room_pass: str,
    url: str,
    room: str,
    *,
    timestamp: int,
    nonce: str,
) -> HubProof:
    """`holder` is the key the pass was asked for."""
    return HubProof(
        room_pass=room_pass,
        url=url,
        ts=timestamp,
        nonce=nonce,
        proof=holder.sign(room_join_message(url, room, timestamp, nonce)),
    )
