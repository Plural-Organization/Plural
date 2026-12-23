import asyncio
import random
import re
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import Final, Self
from urllib.parse import parse_qs, urlsplit, urlunsplit

from pydantic import ValidationError
from websockets.exceptions import ConnectionClosed, WebSocketException

from plural.client.connection import CommandRejected, Wire
from plural.client.projection import Projection
from plural.protocol.codec import ProtocolError, decode_event, decode_record
from plural.protocol.commands import ClientInfo, Command, HubProof, SessionHello
from plural.protocol.envelope import Envelope, ErrorCode, ErrorInfo
from plural.protocol.events import Event, JoinRefused, SessionLive, SessionSnapshot, SessionWelcome

INITIAL_DELAY_S: Final = 0.25
MAX_DELAY_S: Final = 2.0
# A computer that is away may be so for days, and the relay counts every knock from this network.
AWAY_MAX_DELAY_S: Final = 15.0
# With no place in the room everybody waits for one: rarely, and not all at the same moment.
NO_ROOM_DELAY_S: Final = 10.0
# The relay's close code for one connection too many (`relay/rooms.py`).
CLOSE_RATE_LIMITED: Final = 4429
# And for a room whose host is not connected.
CLOSE_NO_HOST: Final = 4404
HOST_KEY = re.compile(r"[A-Za-z0-9_-]{43}")
FATAL: Final = frozenset({ErrorCode.UNAUTHORIZED, ErrorCode.FORBIDDEN, ErrorCode.VERSION_MISMATCH})


@dataclass(frozen=True, slots=True)
class JoinLink:
    url: str
    room: str
    invite: str | None = None
    token: str | None = None
    join: str | None = None
    # The key this room's host proves (ADR 0037). None: it is not known to offer the channel.
    key: str | None = None

    @classmethod
    def parse(cls, raw: str) -> Self:
        parts = urlsplit(raw)
        if parts.scheme not in {"ws", "wss"}:
            raise ValueError("link must start with ws:// or wss://")
        room = parts.path.rstrip("/").rsplit("/", 1)[-1]
        if not room:
            raise ValueError("link has no room")
        query = parse_qs(parts.query)
        key = parse_qs(parts.query, keep_blank_values=True).get("key", [None])[0]
        # Never joined as if it had none: that would send the invite to whoever answers.
        if key is not None and not HOST_KEY.fullmatch(key):
            raise ValueError("link has a damaged key")
        return cls(
            url=urlunsplit((parts.scheme, parts.netloc, parts.path, "", "")),
            room=room,
            invite=query.get("invite", [None])[0],
            token=query.get("token", [None])[0],
            join=query.get("join", [None])[0],
            key=key,
        )


def ran_out(error: ErrorInfo) -> bool:
    """The token only ran out. A host from before 0.4.15 says so in words alone."""
    return error.expired or (
        error.code is ErrorCode.UNAUTHORIZED and error.message == "token expired"
    )


def _closed_with(error: BaseException | None, code: int) -> bool:
    """Whether the relay closed the connection with this code, itself or as the cause of `error`."""
    if isinstance(error, ConnectionClosed):
        return error.rcvd is not None and error.rcvd.code == code
    return error is not None and _closed_with(error.__cause__, code)


class SessionClient:
    def __init__(
        self,
        link: JoinLink,
        *,
        name: str,
        client: ClientInfo,
        hub: Callable[[str, str], HubProof] | None = None,
    ) -> None:
        self.projection = Projection()
        self._hub = hub
        self._link = link
        self._name = name
        self._client = client
        self._token = link.token
        # The link's, until another host proves that the room was handed to it.
        self._key = link.key
        self._wire: Wire | None = None

    @property
    def host_key(self) -> str | None:
        """The key this client knows the room's host by; after a handover, the new host's."""
        return self._key

    async def send(self, command: Command) -> None:
        if self._wire is None:
            raise ConnectionError("not connected")
        await self._wire.request(command, token=self._token)

    async def events(self) -> AsyncIterator[Event]:
        delay = INITIAL_DELAY_S
        while True:
            longest = MAX_DELAY_S
            try:
                opening = Wire.open(self._link.url, room=self._link.room, key=self._key)
                async with await opening as wire:
                    self._key = wire.host_key or self._key
                    await wire.request(self._hello(), token=None)
                    self._wire = wire
                    delay = INITIAL_DELAY_S
                    async for envelope in wire.envelopes():
                        event = self._absorb(envelope)
                        if event is not None:
                            yield event
            except CommandRejected as error:
                if self._another_way(error.error):
                    self._token = None
                elif error.error.code in FATAL:
                    raise
                elif error.error.code is ErrorCode.RATE_LIMITED:
                    delay = NO_ROOM_DELAY_S * (1 + random.random())
            except (OSError, TimeoutError, WebSocketException) as error:
                if _closed_with(error, CLOSE_RATE_LIMITED):
                    delay = NO_ROOM_DELAY_S * (1 + random.random())
                elif _closed_with(error, CLOSE_NO_HOST):
                    longest = AWAY_MAX_DELAY_S
            finally:
                self._wire = None
            await asyncio.sleep(delay)
            delay = min(delay * 2, longest)

    def _another_way(self, refusal: ErrorInfo) -> bool:
        """Whether this person may get in without the token just refused: with a new pass from the
        hub, or by the room's link when the token only ran out. A one-time invite is spent."""
        if self._token is None or refusal.code is not ErrorCode.UNAUTHORIZED:
            return False
        return self._hub is not None or (self._link.join is not None and ran_out(refusal))

    def _hello(self) -> SessionHello:
        return SessionHello(
            client=self._client,
            name=self._name,
            invite=None if self._token else self._link.invite,
            # Beside a token too: when that ran out, it lets the same person into an open room.
            join=self._link.join,
            hub=self._hub(self._link.room, self._link.url)
            if self._hub and not self._token
            else None,
            token=self._token,
            # Without a token it may be somebody else who comes in now: they get the whole state.
            since=self.projection.state.last_seq if self._token and self.projection.ready else None,
            handovers=self.projection.state.handovers,
        )

    def _absorb(self, envelope: Envelope) -> Event | None:
        try:
            record = decode_record(envelope)
            event = record.event if record else decode_event(envelope)
        except (ValidationError, ProtocolError):
            return None
        if record is not None:
            return event if self.projection.apply(record) else None
        match event:
            case JoinRefused(reason=reason):
                raise CommandRejected(ErrorInfo(code=ErrorCode.FORBIDDEN, message=reason))
            case SessionWelcome(token=token, participant=participant, base_policy=base):
                self._token = token
                self.projection.waiting = False
                self.projection.me_id = participant.id
                self.projection.base_policy = base
            case SessionSnapshot(state=state, streaming=streaming):
                self.projection.load(state, streaming)
            case SessionLive(streaming=streaming):
                self.projection.streaming = dict(streaming)
            case _:
                self.projection.observe(event)
        return event
