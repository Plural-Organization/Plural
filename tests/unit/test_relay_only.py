import pytest
from pydantic import ValidationError

from plural.client.connection import Wire
from plural.host.config import HostSettings
from plural.protocol.relay import PLURAL_RELAY, ForeignRelay, plural_relay


@pytest.mark.parametrize(
    "url",
    [
        PLURAL_RELAY,
        f"{PLURAL_RELAY}/r_1",
        "ws://127.0.0.1:8787",
        "ws://localhost:1",
        "ws://[::1]:2",
        "ws://relay.localtest.me:8797",
        "wss://relay.localhost",
    ],
)
def test_plurals_relay_and_this_computer_are_let_through(url: str) -> None:
    assert plural_relay(url) == url


@pytest.mark.parametrize(
    "url",
    [
        "wss://relay.example.com",
        "ws://relay.plrl.host",
        "wss://relay.plrl.host:444",
        "wss://relay.plrl.host.evil.com",
        "wss://x@relay.plrl.host",
        "ws://192.168.1.5:7777",
    ],
)
def test_any_other_relay_is_refused(url: str) -> None:
    with pytest.raises(ForeignRelay):
        plural_relay(url)


def test_a_host_cannot_be_given_its_own_relay(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PLURAL_RELAY_URL", "wss://relay.example.com")
    with pytest.raises(ValidationError, match="not Plural's relay"):
        HostSettings()


async def test_a_guest_does_not_dial_another_relay() -> None:
    with pytest.raises(ForeignRelay):
        await Wire.open("wss://relay.example.com/r_1", room="r_1", key=None)
