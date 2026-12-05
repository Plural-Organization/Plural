from datetime import UTC, datetime, timedelta
from pathlib import PurePath

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from plural.protocol.capability import CapabilityClaims
from plural.protocol.events import ToolStarted
from plural.protocol.models import Role, ToolCallView, ToolRisk
from plural.security.secrets import RedactedStreams, Redactor, is_denied_path
from plural.security.tokens import InvalidToken, TokenSigner

NOW = datetime(2026, 10, 22, tzinfo=UTC)


def claims(ttl: timedelta = timedelta(hours=1)) -> CapabilityClaims:
    return CapabilityClaims(
        room="r_1", participant="p_1", role=Role.PARTICIPANT, iat=NOW, exp=NOW + ttl, jti="t_1"
    )


def test_token_roundtrip() -> None:
    signer = TokenSigner(Ed25519PrivateKey.generate())
    assert signer.verifier.verify(signer.sign(claims()), now=NOW) == claims()


def test_token_rejects_forgery_and_expiry() -> None:
    signer = TokenSigner(Ed25519PrivateKey.generate())
    other = TokenSigner(Ed25519PrivateKey.generate())
    with pytest.raises(InvalidToken):
        signer.verifier.verify(other.sign(claims()), now=NOW)
    with pytest.raises(InvalidToken):
        signer.verifier.verify(signer.sign(claims(timedelta(seconds=-1))), now=NOW)
    with pytest.raises(InvalidToken):
        signer.verifier.verify("garbage", now=NOW)


def test_relay_proof() -> None:
    signer = TokenSigner(Ed25519PrivateKey.generate())
    proof = signer.prove(b"r_1")
    assert signer.verifier.verify_proof(b"r_1", proof)
    assert not signer.verifier.verify_proof(b"r_2", proof)


def test_redaction() -> None:
    redactor = Redactor.from_environment({"ANTHROPIC_API_KEY": "super-secret-value", "HOME": "/x"})
    text = redactor.redact("key=super-secret-value token=sk-ant-abcdefghijklmnopqrstuv home=/x")
    assert "super-secret-value" not in text
    assert "sk-ant-" not in text
    assert "home=/x" in text


@pytest.mark.parametrize(
    ("path", "denied"),
    [
        (".env", True),
        ("app/.env.local", True),
        ("keys/id_ed25519", True),
        (".ssh/config", True),
        ("src/main.py", False),
        (".git/config", True),
        (".env.production", True),
        ("server.pem", True),
        # A template beside a real .env holds placeholders, not secrets.
        (".env.example", False),
        ("app/.env.sample", False),
        (".env.local.template", False),
        ("config.json", False),
        (".ssh/.env.example", True),
    ],
)
def test_denied_paths(path: str, denied: bool) -> None:
    assert is_denied_path(PurePath(path)) is denied


def test_google_api_keys_are_masked_without_being_registered() -> None:
    key = "AIzaSyD9tSrke72PouQMnMXa7eZSW0jkFMBWYxA"
    assert Redactor().redact(f"key={key}") == "key=[REDACTED]"


AWKWARD = ('pa"ss\\word-123456', "-----BEGIN KEY-----\nabcdef123456\n-----END KEY-----")
API_KEY = "sk-ant-api03-AAAABBBBCCCCDDDDEEEEFFFF"


@pytest.mark.parametrize("secret", AWKWARD)
def test_a_secret_with_quotes_or_line_breaks_is_masked_in_an_event(secret: str) -> None:
    call = ToolCallView(
        id="c1",
        name="bash",
        risk=ToolRisk.EXEC,
        subject=f"echo {secret}",
        args={"nested": [secret]},
    )

    scrubbed = Redactor([secret]).scrub(ToolStarted(run_id="r", call=call))

    assert scrubbed.call.subject == "echo [REDACTED]"
    assert scrubbed.call.args == {"nested": ["[REDACTED]"]}


@pytest.mark.parametrize("secret", [API_KEY, "plain-registered-secret", *AWKWARD])
def test_a_secret_is_masked_however_the_stream_cuts_it(secret: str) -> None:
    redactor = Redactor([] if secret == API_KEY else [secret])
    text = f"before {secret} after"
    for size in range(1, len(text) + 1):
        streams = RedactedStreams(redactor)
        pieces = [streams.feed("m", text[at : at + size]) for at in range(0, len(text), size)]
        pieces.append(streams.close("m"))

        assert "".join(pieces) == "before [REDACTED] after", size
        assert not any(secret[:12] in piece for piece in pieces), size


def test_a_stream_holds_back_only_what_could_still_be_a_secret() -> None:
    streams = RedactedStreams(Redactor(["plain-registered-secret"]))

    assert streams.feed("a", "hello world.") == "hello world."
    assert streams.feed("a", " say plain-reg") == " say "
    assert streams.feed("b", "other stream") == "other stream"
    # A last "s" could start "sk-", so it waits for the next piece or for the end.
    assert streams.feed("a", "ular words") == "plain-regular word"
    assert streams.close("a") == "s"
