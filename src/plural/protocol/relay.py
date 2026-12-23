from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import Field, TypeAdapter

from plural import __version__
from plural.protocol.models import Model

# What every Plural client calls itself to a relay. A relay may serve only these (and the web
# client by its origin). It keeps scanners and stray scripts out, it is not authentication: anyone
# can send the header.
USER_AGENT = f"plural/{__version__}"
AGENT_PREFIXES = ("plural/", "plural-client")

# Plural's relay: rooms and computers go through no other. PLURAL_RELAY in client/src/relay.ts must
# change with it.
PLURAL_RELAY = "wss://relay.plrl.host"
# Names that only ever mean this computer, for development and tests against a local relay:
# docs/development.md names it relay.localtest.me, a public name for 127.0.0.1.
_HERE = ("localhost", "127.0.0.1", "::1")
_HERE_SUFFIXES = (".localhost", ".localtest.me")


class ForeignRelay(ValueError):
    """A relay that is not Plural's: nothing is sent there."""

    def __init__(self, host: str) -> None:
        super().__init__(f"{host} is not Plural's relay; rooms go only through {PLURAL_RELAY}")
        self.host = host


def plural_relay(url: str) -> str:
    """`url` if it is Plural's relay or on this computer; raises ForeignRelay otherwise."""
    parts = urlsplit(url.strip())
    if parts.scheme not in ("ws", "wss") or not parts.hostname:
        raise ValueError(f"{url} is not a relay address")
    ours = f"{parts.scheme}://{parts.netloc}" == PLURAL_RELAY
    if ours or parts.hostname in _HERE or parts.hostname.endswith(_HERE_SUFFIXES):
        return url
    raise ForeignRelay(parts.netloc)


# Said by the relay (with close code 4429) and by the host to someone there is no place for.
NO_ROOM = "There is no room in this session right now. You get in as soon as there is."

# The most the relay sends a host or a computer in one message, checked on the serialized frame: a
# guest's text grows when wrapped (a control character is six bytes in JSON). Hosts read
# HOST_MAX_MESSAGE_BYTES, which leaves room above it, and released hosts read 8 MiB.
MAX_RELAY_FRAME_BYTES = 6 * 1024 * 1024
HOST_MAX_MESSAGE_BYTES = MAX_RELAY_FRAME_BYTES + 2 * 1024 * 1024


class RelayOpen(Model):
    type: Literal["relay.open"] = "relay.open"
    room: str
    public_key: str
    proof: str
    # A certificate from an accounts service, for a relay that asks hosts to belong to an account.
    entitlement: str | None = None
    # The old host's signed word that this key takes over a room that another key holds (ADR 0019).
    succession: str | None = None


class RelayFrame(Model):
    type: Literal["relay.frame"] = "relay.frame"
    conn: str
    data: str


class RelayClosed(Model):
    type: Literal["relay.closed"] = "relay.closed"
    conn: str


class RelayHttpRequest(Model):
    """A browser's request for a host's preview, which the relay hands to the room's host."""

    type: Literal["relay.http"] = "relay.http"
    id: str
    method: str
    path: str
    headers: list[tuple[str, str]] = Field(default_factory=list[tuple[str, str]])
    body: str = ""


class RelayHttpReply(Model):
    """The host's answer in parts: the first carries the status and headers, the last says `end`."""

    type: Literal["relay.http.reply"] = "relay.http.reply"
    id: str
    status: int = 0
    headers: list[tuple[str, str]] = Field(default_factory=list[tuple[str, str]])
    body: str = ""
    end: bool = False


RelayMessage = Annotated[
    RelayOpen | RelayFrame | RelayClosed | RelayHttpRequest | RelayHttpReply,
    Field(discriminator="type"),
]

RELAY_MESSAGES: TypeAdapter[RelayMessage] = TypeAdapter(RelayMessage)
