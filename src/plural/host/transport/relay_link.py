import asyncio
import base64
import binascii
import random
from collections.abc import Awaitable, Callable
from contextlib import suppress

import structlog
from pydantic import ValidationError
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, WebSocketException

from plural.host.inbox import Disconnected, Inbox, Incoming
from plural.host.preview import PreviewProxy
from plural.host.transport.sealing import HostSeal, Line
from plural.protocol.envelope import Envelope
from plural.protocol.relay import (
    HOST_MAX_MESSAGE_BYTES,
    RELAY_MESSAGES,
    USER_AGENT,
    RelayClosed,
    RelayFrame,
    RelayHttpReply,
    RelayHttpRequest,
    RelayOpen,
    plural_relay,
)
from plural.security.channel import ChannelError
from plural.security.service_time import heard

log = structlog.get_logger(__name__)

# Raw bytes per reply part, kept well under the relay's message limit once in base64.
REPLY_CHUNK_BYTES = 512 * 1024
# Close codes of a relay that requires an account (ADR 0017). The first two will not pass until the
# person signs in, so the host waits long between tries instead of knocking every few seconds.
ACCOUNT_REFUSED = frozenset({4402, 4403})
# The relay closes a host with this when its own word gave the room to another host's key.
HANDED_OVER = 4411
# Another key holds the room on the relay: another computer, or another account. The host keeps
# trying, slowly, and says so instead of looking like a dropped link.
ROOM_TAKEN = 4409
ROOM_TAKEN_REASON = (
    "Another computer holds this room on the relay. Stop the session there, or start a new one."
)
# The relay says nothing when it takes a host in and closes at once when it does not: a host whose
# socket stays open this long was taken in.
SETTLE_S = 0.5
REFUSED_DELAY_S = 60.0
# The relay shut this host out for a limit (4429): trying again at once cannot help, so the wait
# between tries grows to a minute, with jitter so that hosts that were cut off together do not
# come back together.
RATE_LIMITED = 4429
BACKOFF_START_S = 1.0
BACKOFF_CAP_S = 60.0
RATE_LIMIT_REASON = (
    "the relay takes no more sessions from here now: close one to others, or try again later"
)


def backoff_delay(attempt: int, *, jitter: float | None = None) -> float:
    """Seconds to wait before try number `attempt` (0 is the first retry): 1, 2, 4 ... 60, spread
    over +-25% by `jitter` in [0, 1) (random when not given), never above the cap."""
    base = min(BACKOFF_START_S * 2**attempt, BACKOFF_CAP_S)
    spread = random.random() if jitter is None else jitter
    return min(base * (0.75 + 0.5 * spread), BACKOFF_CAP_S)


# What the relay may send: a guest's message, or a preview request's body in base64 with headers.
MAX_RELAY_MESSAGE_BYTES = HOST_MAX_MESSAGE_BYTES
# The first command on every connection; anything else first means the host lost track of it.
HELLO = "session.hello"
# A guest that opened a channel and does not say who it is holds one of the room's places. A client
# may still fetch a pass from the hub before it does, so this is longer than the relay's own limit.
HELLO_PATIENCE_S = 30.0


class Outbox(asyncio.Queue[str]):
    """What waits for the line to the relay, for every guest together. Once it is full the line
    stood still too long: whatever is left out now nobody would send again, so the line ends, and
    everyone comes back and asks for what they missed."""

    def __init__(self, size: int, end: Callable[[], None]) -> None:
        super().__init__(size)
        self._end = end
        self.over = False

    def say(self, text: str) -> None:
        if self.over:
            return
        try:
            self.put_nowait(text)
        except asyncio.QueueFull:
            log.warning("relay.outbox_full")
            self.over = True
            self._end()


class RelayConnection:
    def __init__(
        self, connection_id: str, outbox: Outbox, seal: HostSeal, ended: Callable[[str], None]
    ) -> None:
        self._id = connection_id
        self._outbox = outbox
        self._ended = ended
        self.line = Line(seal)
        # The actor has heard of it: it said hello.
        self.greeted = False

    @property
    def id(self) -> str:
        return self._id

    @property
    def sealed(self) -> bool:
        return self.line.sealed

    @property
    def transcript(self) -> bytes | None:
        return self.line.transcript

    def send(self, envelope: Envelope) -> None:
        if (text := self.line.write(envelope)) is not None:
            self.answer(text)

    def answer(self, text: str) -> None:
        self._outbox.say(RelayFrame(conn=self._id, data=text).model_dump_json())

    def close(self, reason: str) -> None:
        self._outbox.say(RelayClosed(conn=self._id).model_dump_json())
        # The relay does not say back that it closed.
        self._ended(self._id)


class RelayLink:
    def __init__(
        self,
        *,
        url: str,
        seal: HostSeal,
        queue_size: int = 4096,
        max_delay_s: float = 5,
        preview: PreviewProxy | None = None,
        entitlement: Callable[[], Awaitable[str | None]] | None = None,
        on_displaced: Callable[[], None] | None = None,
        on_status: Callable[[bool, str | None, float | None], None] | None = None,
    ) -> None:
        self._on_displaced = on_displaced
        self._on_status = on_status
        # A host that was handed this room carries the old host's word until the relay has taken it.
        self._succession: str | None = None
        self._settled = asyncio.Event()
        # Why the relay does not take this host in, when it said.
        self.problem: str | None = None
        # Every way a host gets its relay (settings, a takeover, a request) ends here.
        self.url = plural_relay(url).rstrip("/")
        self._seal = seal
        self._room = seal.room
        self._signer = seal.signer
        self._queue_size = queue_size
        self._max_delay_s = max_delay_s
        self._preview = preview
        self._entitlement = entitlement

    async def settled(self) -> None:
        """Returns once the relay has taken this host in, so a person sent to it finds it."""
        await self._settled.wait()

    def succeed_with(self, statement: str) -> None:
        """The old host's signed word that this host's key now holds the room (ADR 0019)."""
        self._succession = statement
        self._seal.successions.append(statement)

    @property
    def successions(self) -> list[str]:
        """How the room came to this host's key, the oldest statement first."""
        return list(self._seal.successions)

    async def serve(self, inbox: Inbox) -> None:
        loop = asyncio.get_running_loop()
        delay = 0.5
        failures = 0
        limited = False
        while True:
            started = loop.time()
            error: BaseException | None = None
            try:
                async with connect(
                    f"{self.url}/host/{self._room}",
                    user_agent_header=USER_AGENT,
                    max_size=MAX_RELAY_MESSAGE_BYTES,
                ) as socket:
                    if socket.response is not None:
                        heard(self.url, socket.response.headers.get("date"))
                    await self._session(socket, inbox)
            except (OSError, WebSocketException) as caught:
                error = caught
            if error is not None and _handed_over(error):
                # The room has another host now: this one stops, it does not knock again.
                if self._on_displaced is not None:
                    self._on_displaced()
                return
            # A socket the relay closes at once was not taken in: it earns no reset.
            if loop.time() - started >= SETTLE_S:
                delay, failures = 0.5, 0
                if limited:
                    limited = False
                    log.info("relay.recovered")
                    self._status(True, None, None)
            wait = delay
            if error is not None and (refused := _account_refusal(error)) is not None:
                log.error("relay.account_required", reason=refused)
                self.problem = refused
                wait = max(delay, REFUSED_DELAY_S)
            elif error is not None and _closed_with(error, ROOM_TAKEN):
                log.warning("relay.room_taken")
                wait = max(delay, REFUSED_DELAY_S)
                # Said again as connected once the room is this host's.
                limited = True
                self._status(False, ROOM_TAKEN_REASON, wait)
            elif error is not None and _rate_limited(error):
                wait = backoff_delay(failures)
                failures += 1
                # A relay says which of its limits it was; an older one only closes.
                reason = _close_reason(error) or RATE_LIMIT_REASON
                if not limited:
                    limited = True
                    log.warning("relay.rate_limited", reason=reason)
                self._status(False, reason, wait)
            else:
                if error is not None:
                    log.warning("relay.disconnected", error=str(error))
                delay = min(delay * 2, self._max_delay_s)
            await asyncio.sleep(wait)

    def _status(self, connected: bool, reason: str | None, retry_in_s: float | None) -> None:
        self.problem = reason
        if self._on_status is not None:
            self._on_status(connected, reason, retry_in_s)

    async def _session(self, socket: ClientConnection, inbox: Inbox) -> None:
        opening = RelayOpen(
            room=self._room,
            public_key=self._signer.verifier.public_b64(),
            proof=self._signer.prove(self._room.encode()),
            entitlement=None if self._entitlement is None else await self._entitlement(),
            succession=self._succession,
        )
        await socket.send(opening.model_dump_json())
        loop = asyncio.get_running_loop()
        settling = loop.call_later(SETTLE_S, self._settled.set)

        # Not a polite close, which would wait behind what the line does not take.
        outbox = Outbox(self._queue_size, lambda: socket.transport.abort())
        links: dict[str, RelayConnection] = {}
        requests: set[asyncio.Task[None]] = set()

        def ended(connection_id: str) -> None:
            link = links.pop(connection_id, None)
            if link is not None and link.greeted:
                inbox.put(Disconnected(link))

        def give_up(link: RelayConnection) -> None:
            if links.get(link.id) is link and not link.greeted:
                link.close("no hello")

        writer = asyncio.create_task(_pump(socket, outbox))
        try:
            async for raw in socket:
                try:
                    message = RELAY_MESSAGES.validate_json(raw)
                except ValidationError:
                    continue
                match message:
                    case RelayFrame(conn=connection_id, data=data):
                        link = links.get(connection_id)
                        if link is None:
                            link = links[connection_id] = RelayConnection(
                                connection_id, outbox, self._seal, ended
                            )
                            loop.call_later(HELLO_PATIENCE_S, give_up, link)
                        try:
                            said = link.line.read(data)
                        except ChannelError as error:
                            log.warning("relay.channel_broken", reason=str(error))
                            link.close("rejoin")
                            continue
                        if isinstance(said, str):
                            link.answer(said)
                        elif said is None:
                            continue
                        elif not link.greeted and said.type != HELLO:
                            # A guest this host has never greeted: it joined before the relay
                            # socket dropped and the relay kept it. Closing it makes the client
                            # reconnect and say hello again, instead of every command failing on
                            # a connection no one is bound to.
                            link.close("rejoin")
                        else:
                            link.greeted = True
                            await inbox.put_external(Incoming(link, said))
                    case RelayClosed(conn=connection_id):
                        closed = links.pop(connection_id, None)
                        if closed is not None and closed.greeted:
                            await inbox.put_external(Disconnected(closed))
                    case RelayHttpRequest() if self._preview is not None:
                        task = asyncio.create_task(_answer(self._preview, message, outbox))
                        requests.add(task)
                        task.add_done_callback(requests.discard)
                    case RelayOpen() | RelayHttpRequest() | RelayHttpReply():
                        pass
        finally:
            settling.cancel()
            writer.cancel()
            for task in requests:
                task.cancel()
            for link in links.values():
                if link.greeted:
                    await inbox.put_external(Disconnected(link))


def _closed_with(error: BaseException, code: int) -> bool:
    return (
        isinstance(error, ConnectionClosed) and error.rcvd is not None and error.rcvd.code == code
    )


def _handed_over(error: BaseException) -> bool:
    return _closed_with(error, HANDED_OVER)


def _rate_limited(error: BaseException) -> bool:
    return (
        isinstance(error, ConnectionClosed)
        and error.rcvd is not None
        and error.rcvd.code == RATE_LIMITED
    )


def _close_reason(error: BaseException) -> str | None:
    rcvd = error.rcvd if isinstance(error, ConnectionClosed) else None
    return (rcvd.reason or None) if rcvd is not None else None


def _account_refusal(error: BaseException) -> str | None:
    """The relay's reason, when it closed the socket because this host has no valid account."""
    if (
        isinstance(error, ConnectionClosed)
        and error.rcvd is not None
        and error.rcvd.code in ACCOUNT_REFUSED
    ):
        return error.rcvd.reason or "this relay needs you signed in: run plural login"
    return None


async def _answer(
    preview: PreviewProxy, request: RelayHttpRequest, outbox: asyncio.Queue[str]
) -> None:
    try:
        body = base64.b64decode(request.body, validate=True)
    except binascii.Error:
        await outbox.put(RelayHttpReply(id=request.id, status=400, end=True).model_dump_json())
        return
    try:
        reply = await preview.handle(request.method, request.path, request.headers, body)
    except Exception:
        # Whatever went wrong, the browser hears now rather than at the relay's timeout.
        log.exception("preview.request_failed")
        await outbox.put(RelayHttpReply(id=request.id, status=502, end=True).model_dump_json())
        return
    parts = [
        reply.body[at : at + REPLY_CHUNK_BYTES]
        for at in range(0, len(reply.body), REPLY_CHUNK_BYTES)
    ] or [b""]
    for index, part in enumerate(parts):
        first = index == 0
        await outbox.put(
            RelayHttpReply(
                id=request.id,
                status=reply.status if first else 0,
                headers=reply.headers if first else [],
                body=base64.b64encode(part).decode(),
                end=index == len(parts) - 1,
            ).model_dump_json()
        )


async def _pump(socket: ClientConnection, outbox: asyncio.Queue[str]) -> None:
    with suppress(ConnectionClosed):
        while True:
            await socket.send(await outbox.get())
