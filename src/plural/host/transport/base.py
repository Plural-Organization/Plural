from typing import Protocol

from plural.protocol.envelope import Envelope


class Connection(Protocol):
    @property
    def id(self) -> str: ...

    def send(self, envelope: Envelope) -> None: ...

    def close(self, reason: str) -> None: ...
