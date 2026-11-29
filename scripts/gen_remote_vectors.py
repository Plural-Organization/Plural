"""Vectors that hold `client/src/remote/channel.ts` to `plural.security.channel` (ADR 0020).

Run with `--check` to fail when the committed file is not what the Python side produces."""

import json
import sys
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

from plural.protocol.remote import machine_id, pairing_fragment
from plural.security.channel import Channel, Ephemeral, Transcript, pair_mac
from plural.security.tokens import TokenSigner, b64encode

FIXTURES = Path(__file__).resolve().parents[1] / "client" / "test" / "fixtures"
OUTPUT = FIXTURES / "remote-vectors.json"

DEVICE_SEED = bytes(range(32))
COMPUTER_SEED = bytes(range(32, 64))
DEVICE_EPHEMERAL = bytes(range(64, 96))
COMPUTER_EPHEMERAL = bytes(range(96, 128))
SECRET = b64encode(bytes(range(128, 160)))
NAME = "Телефон Алии"
TO_DAEMON = ('{"type":"request","id":"1","op":"sessions.list","args":{}}', "второе сообщение")
TO_DEVICE = ('{"type":"accepted","computer":"mac","version":"1"}', "ответ 😀")


def render() -> str:
    device = TokenSigner(Ed25519PrivateKey.from_private_bytes(DEVICE_SEED))
    computer = TokenSigner(Ed25519PrivateKey.from_private_bytes(COMPUTER_SEED))
    mine = Ephemeral(X25519PrivateKey.from_private_bytes(DEVICE_EPHEMERAL))
    theirs = Ephemeral(X25519PrivateKey.from_private_bytes(COMPUTER_EPHEMERAL))
    key = computer.verifier.public_b64()
    transcript = Transcript(
        machine_id(key), device.verifier.public_b64(), key, mine.public_b64, theirs.public_b64
    )
    shared = mine.shared(theirs.public_b64)
    from_device = Channel.derive(shared, transcript, "device")
    from_daemon = Channel.derive(shared, transcript, "daemon")
    document: dict[str, Any] = {
        "machine": transcript.machine,
        "device_key": transcript.device,
        "computer_key": key,
        "device_ephemeral_private": b64encode(DEVICE_EPHEMERAL),
        "device_ephemeral": mine.public_b64,
        "computer_ephemeral": theirs.public_b64,
        "device_seed": b64encode(DEVICE_SEED),
        "daemon_signature": computer.prove(transcript.to_sign("daemon")),
        "device_signature": device.prove(transcript.to_sign("device")),
        "pairing_fragment": pairing_fragment(
            machine=machine_id(key), key=key, secret=SECRET, relay="wss://relay.example", name=NAME
        ),
        "pair": {"secret": SECRET, "name": NAME, "mac": pair_mac(SECRET, transcript, NAME)},
        "to_daemon": [{"plain": text, "sealed": from_device.seal(text)} for text in TO_DAEMON],
        "to_device": [{"plain": text, "sealed": from_daemon.seal(text)} for text in TO_DEVICE],
    }
    return json.dumps(document, indent=2, ensure_ascii=False) + "\n"


def main() -> None:
    text = render()
    if "--check" in sys.argv:
        if not OUTPUT.exists() or OUTPUT.read_text(encoding="utf-8") != text:
            sys.exit(f"{OUTPUT} is stale: run python scripts/gen_remote_vectors.py")
        return
    OUTPUT.write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
