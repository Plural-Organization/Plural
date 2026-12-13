"""The sealed channel to a room's host (ADR 0037), and what a relay in the middle cannot do."""

import base64
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from pydantic import ValidationError

from plural.protocol.capability import SuccessionClaims
from plural.protocol.sealed import FROM_GUEST, SealHello, SealWelcome
from plural.security import device_proof
from plural.security.channel import Channel, ChannelError, Ephemeral, Transcript
from plural.security.room_channel import Greeting, RoomTranscript, UnexpectedHost, answer, follows
from plural.security.succession import sign_succession
from plural.security.tokens import TokenSigner, b64encode

ROOM = "r_one"
VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[2] / "client/test/fixtures/room-vectors.json").read_text("utf-8")
)


def host() -> TokenSigner:
    return TokenSigner(Ed25519PrivateKey.generate())


def met(signer: TokenSigner) -> tuple[Channel, Channel]:
    greeting = Greeting(ROOM, signer.verifier.public_b64())
    welcome, at_host = answer(greeting.hello, room=ROOM, signer=signer)
    return greeting.finish(welcome).channel, at_host


def test_each_side_opens_what_the_other_sealed_once_and_in_order() -> None:
    guest, at_host = met(host())
    first, second = guest.seal("токен"), guest.seal("вопрос")
    assert "токен" not in first
    with pytest.raises(ChannelError):
        at_host.open(second)
    assert at_host.open(first) == "токен"
    with pytest.raises(ChannelError):
        at_host.open(first)
    assert at_host.open(second) == "вопрос"

    reply = at_host.seal("ответ")
    assert guest.open(reply) == "ответ"
    with pytest.raises(ChannelError):
        guest.open(guest.seal("sent back by the relay"))


def test_every_connection_has_keys_of_its_own() -> None:
    signer = host()
    guest, _ = met(signer)
    _, another = met(signer)
    with pytest.raises(ChannelError):
        another.open(guest.seal("recorded"))


def test_the_client_tells_nothing_before_the_host_proves_its_key() -> None:
    hello = Greeting(ROOM, host().verifier.public_b64()).hello
    assert set(hello.model_dump()) == {"type", "v", "ephemeral"}


def test_another_host_is_named_to_the_client_and_gets_no_channel() -> None:
    known, other = host(), host()
    greeting = Greeting(ROOM, known.verifier.public_b64())
    welcome, _ = answer(greeting.hello, room=ROOM, signer=other)
    with pytest.raises(UnexpectedHost) as caught:
        greeting.finish(welcome)
    assert caught.value.key == other.verifier.public_b64()


def test_once_a_client_met_the_new_host_the_former_one_is_refused() -> None:
    former, new = host(), host()
    now = datetime.now(UTC)
    claims = SuccessionClaims(
        room=ROOM,
        from_key=former.verifier.public_b64(),
        to_key=new.verifier.public_b64(),
        last_seq=1,
        iat=now,
        exp=now,
    )
    word = (sign_succession(former, claims),)

    first = Greeting(ROOM, former.verifier.public_b64())
    welcome, _ = answer(first.hello, room=ROOM, signer=new, successions=word)
    known = first.finish(welcome).host_key
    assert known == new.verifier.public_b64()

    later = Greeting(ROOM, known)
    for words in ((), word):
        stale, _ = answer(later.hello, room=ROOM, signer=former, successions=words)
        with pytest.raises(UnexpectedHost):
            later.finish(stale)


def test_a_key_shown_without_its_signature_is_not_even_asked_about() -> None:
    known, other = host(), host()
    greeting = Greeting(ROOM, known.verifier.public_b64())
    welcome, _ = answer(greeting.hello, room=ROOM, signer=other)
    for shown in (known, host()):
        claimed = welcome.model_copy(update={"host_key": shown.verifier.public_b64()})
        with pytest.raises(ChannelError) as caught:
            greeting.finish(claimed)
        assert not isinstance(caught.value, UnexpectedHost)


def test_a_relay_cannot_put_a_key_of_its_own_between_the_two() -> None:
    signer = host()
    greeting = Greeting(ROOM, signer.verifier.public_b64())
    for_relay, _ = answer(SealHello(ephemeral=Ephemeral().public_b64), room=ROOM, signer=signer)
    honest, _ = answer(greeting.hello, room=ROOM, signer=signer)
    for forged in (for_relay, honest.model_copy(update={"ephemeral": Ephemeral().public_b64})):
        with pytest.raises(ChannelError, match="did not prove"):
            greeting.finish(forged)


def test_an_answer_for_another_room_of_the_same_host_is_refused() -> None:
    signer = host()
    greeting = Greeting(ROOM, signer.verifier.public_b64())
    welcome, _ = answer(greeting.hello, room="r_two", signer=signer)
    with pytest.raises(ChannelError, match="did not prove"):
        greeting.finish(welcome)


def test_a_remote_control_signature_is_not_a_rooms() -> None:
    """The computer signs both with one key (ADR 0020), so neither may pass for the other."""
    signer, mine, theirs = host(), Ephemeral(), Ephemeral()
    key = signer.verifier.public_b64()
    greeting = Greeting(ROOM, key, mine)
    remote = Transcript(ROOM, key, key, mine.public_b64, theirs.public_b64)
    for side in ("daemon", "device"):
        signature = signer.prove(remote.to_sign(side))
        with pytest.raises(ChannelError, match="did not prove"):
            greeting.finish(
                SealWelcome(ephemeral=theirs.public_b64, host_key=key, signature=signature)
            )
    room = RoomTranscript(ROOM, key, mine.public_b64, theirs.public_b64)
    assert not signer.verifier.verify_proof(remote.to_sign("daemon"), signer.prove(room.to_sign()))


def test_a_key_that_gives_everyone_the_same_secret_is_refused() -> None:
    signer, zero = host(), b64encode(bytes(32))
    with pytest.raises(ChannelError):
        answer(SealHello(ephemeral=zero), room=ROOM, signer=signer)


def test_a_hello_that_is_not_one_is_refused() -> None:
    good = Ephemeral().public_b64
    for body in (
        {"type": "seal.hello", "v": 2, "ephemeral": good},
        {"type": "seal.hello", "ephemeral": "short"},
        {"type": "session.hello"},
    ):
        with pytest.raises(ValidationError):
            FROM_GUEST.validate_python(body)


@pytest.mark.parametrize("case", VECTORS["trust"], ids=lambda case: case["name"])
def test_which_host_a_client_follows(case: dict[str, Any]) -> None:
    found = follows(case["expected"], case["key"], VECTORS["room"], case["successions"])
    assert found is case["follows"]


def test_a_device_proof_matches_the_shared_vector() -> None:
    device = VECTORS["device"]
    transcript = base64.urlsafe_b64decode(device["transcript"] + "==")
    assert device_proof.proves(device["key"], transcript, device["signature"])
    assert not device_proof.proves(device["key"], transcript + b"x", device["signature"])
    # A room's own handshake signature never passes for a device's.
    assert not device_proof.proves(VECTORS["host_key"], transcript, VECTORS["welcome"]["signature"])
