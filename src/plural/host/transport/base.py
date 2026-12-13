from typing import Protocol

from plural.protocol.envelope import Envelope


class Connection(Protocol):
    @property
    def id(self) -> str: ...

    @property
    def sealed(self) -> bool:
        """Nothing between the client and this host can read what they say (ADR 0037)."""
        ...

    @property
    def transcript(self) -> bytes | None:
        """The sealed handshake of this connection, None when it is not sealed (ADR 0039)."""
        ...

    def send(self, envelope: Envelope) -> None: ...

    def close(self, reason: str) -> None: ...
