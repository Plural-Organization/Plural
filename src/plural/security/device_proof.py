"""A device's proof that it holds a key with host rights on this computer (ADR 0039).

It signs the transcript of the sealed connection it came on (`room_channel.RoomTranscript`). The
host's fresh key in it is the challenge, so the proof is worth nothing on any other connection. Its
own prefix keeps it from passing for a room handshake or remote control, which use the same keys.
`client/src/device-proof.ts` mirrors this file; shared vectors hold them together."""

from typing import Final

from plural.security.tokens import TokenVerifier

PREFIX: Final = "plural-device:1"


def join_message(transcript: bytes) -> bytes:
    return f"{PREFIX}:join\n".encode() + transcript


def proves(key: str, transcript: bytes, signature: str) -> bool:
    try:
        holder = TokenVerifier.from_b64(key)
    except ValueError:
        return False
    return holder.verify_proof(join_message(transcript), signature)
