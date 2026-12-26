import asyncio
import base64
import binascii
import re
import secrets
import time
from collections import Counter
from collections.abc import AsyncIterator, Callable
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Final

import structlog
from starlette.requests import ClientDisconnect, Request
from starlette.responses import PlainTextResponse, Response, StreamingResponse
from starlette.websockets import WebSocket, WebSocketDisconnect

from plural.protocol.relay import (
    MAX_RELAY_FRAME_BYTES,
    NO_ROOM,
    RELAY_MESSAGES,
    RelayClosed,
    RelayFrame,
    RelayHttpReply,
    RelayHttpRequest,
    RelayOpen,
)
from plural.relay.entitlements import EntitlementWatch, Outcome
from plural.relay.journal import Journal, NoJournal
from plural.relay.limits import PeerGate, RelayLimits, Throttle, TokenBucket, peer_of
from plural.relay.room_keys import RoomKeys
from plural.security.succession import InvalidSuccession, verify_succession
from plural.security.tokens import TokenVerifier

CLOSE_BAD_OPEN = 4400
CLOSE_BAD_PROOF = 4401
CLOSE_NO_HOST = 4404
CLOSE_ROOM_TAKEN = 4409
# The room's host is another one now: guests come back and say who they are to it.
CLOSE_HOST_CHANGED = 4410
# Said to a host whose room its own word gave to another key: it is not the host any more.
CLOSE_HANDED_OVER = 4411
CLOSE_TOO_LARGE = 4413
CLOSE_RATE_LIMITED = 4429
CLOSE_SLOW = 4408
# How many rooms the relay keeps in all, hosted or waiting for their hosts, per hosted room allowed.
KEPT_ROOMS_PER_HOSTED = 4
# Said with CLOSE_RATE_LIMITED to a host or computer that sent more than the relay carries.
TOO_MUCH_REASON = "this computer sent more than the relay carries at once: it will reconnect"
# Said with it to a guest who was not let in yet; the client shows it to the person.
TOO_MANY_REASON = "Too many connections from this network at once. Plural keeps trying."
# A relay run with --require-account: the host sent no certificate, or one that does not hold.
CLOSE_ACCOUNT_REQUIRED = 4402
CLOSE_ACCOUNT_INVALID = 4403
# The accounts key is not known yet, so no certificate can be judged. The host may try again.
CLOSE_ACCOUNT_UNAVAILABLE = 4503

log = structlog.get_logger(__name__)

# What a preview's answer may not set on the relay's address, which every preview shares. The
# framing headers go here too, whatever the host did: a host that is older, or an app that sets
# them again, must not turn the canvas into "refused to connect".
_UNSAFE_PREVIEW_HEADERS = frozenset(
    {
        "x-frame-options",
        "content-security-policy",
        "content-security-policy-report-only",
        "cross-origin-embedder-policy",
        "cross-origin-opener-policy",
        "cross-origin-resource-policy",
        "connection",
        "keep-alive",
        "transfer-encoding",
        "trailer",
        "upgrade",
        "content-length",
        "content-encoding",
        "strict-transport-security",
        "clear-site-data",
        "service-worker-allowed",
        "alt-svc",
    }
)
# What a host hands out after `/p/<room>/` (`token_urlsafe(24)`); anything else is not worth
# troubling the host with.
_PREVIEW_SECRET = re.compile(r"[A-Za-z0-9_-]{32}(/|$)")
_FORWARDED_HEADERS = frozenset({"host", "connection", "upgrade", "content-length", "forwarded"})


# What a host is told when this relay requires an account and its certificate does not hold.
# People read the reasons, so they say what to do.
REFUSALS: Final[dict[Outcome, tuple[int, str]]] = {
    Outcome.NONE: (CLOSE_ACCOUNT_REQUIRED, "this relay needs you signed in: run plural login"),
    Outcome.EXPIRED: (CLOSE_ACCOUNT_INVALID, "your sign-in has expired: run plural login"),
    Outcome.FORGED: (CLOSE_ACCOUNT_INVALID, "your sign-in is not valid here: run plural login"),
    Outcome.MALFORMED: (CLOSE_ACCOUNT_INVALID, "your sign-in is not valid here: run plural login"),
    Outcome.OTHER_KEY: (
        CLOSE_ACCOUNT_INVALID,
        "your sign-in belongs to another computer: run plural login",
    ),
    Outcome.UNVERIFIED: (
        CLOSE_ACCOUNT_UNAVAILABLE,
        "this relay cannot check accounts right now, try again shortly",
    ),
}


class Outbox:
    """Sends one socket's messages in order, from a task of its own. A loop that closes it never
    waits on that socket's client, and a client that stopped reading is closed without first
    being sent what it has not read."""

    def __init__(self, socket: WebSocket, size: int, budget: int) -> None:
        self._socket = socket
        # Each message with its size in bytes, or a close code.
        self._queue: asyncio.Queue[tuple[str, int] | int] = asyncio.Queue(maxsize=size)
        self._budget = budget
        self._held = 0
        self._closed = False
        self._task = asyncio.create_task(self._pump())

    def push(self, text: str) -> bool:
        size = len(text.encode())
        if self._closed or self._held + size > self._budget:
            return False
        try:
            self._queue.put_nowait((text, size))
        except asyncio.QueueFull:
            return False
        self._held += size
        return True

    def close(self, code: int, *, flush: bool = False) -> None:
        """Closes the socket after what is queued with `flush` (a host's last word to a guest),
        else at once, dropping what is queued. A queue too full to wait behind closes at once as
        slow."""
        if self._closed:
            return
        self._closed = True
        if flush:
            try:
                self._queue.put_nowait(code)
            except asyncio.QueueFull:
                code = CLOSE_SLOW
            else:
                return
        self._task.cancel()
        while not self._queue.empty():
            self._queue.get_nowait()
        self._held = 0
        self._task = asyncio.create_task(self._close(code))

    def stop(self) -> None:
        self._task.cancel()

    async def _pump(self) -> None:
        with suppress(WebSocketDisconnect, RuntimeError):
            while True:
                item = await self._queue.get()
                if isinstance(item, int):
                    await self._socket.close(item)
                    return
                text, size = item
                self._held -= size
                await self._socket.send_text(text)

    async def _close(self, code: int) -> None:
        with suppress(WebSocketDisconnect, RuntimeError):
            await self._socket.close(code)


async def receive_text(socket: WebSocket) -> str:
    """The next text message; a binary one raises ValueError, as the protocol has none."""
    message = await socket.receive()
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(message.get("code", 1000), message.get("reason"))
    text = message.get("text")
    if text is None:
        raise ValueError("a binary frame")
    return text


@dataclass(slots=True)
class Room:
    public_key: str
    # The account of a host with a valid certificate: who the room belongs to.
    account: str | None = None
    host: Outbox | None = None
    guests: dict[str, Outbox] = field(default_factory=dict[str, Outbox])
    vacated_at: float | None = None
    requests: dict[str, "asyncio.Queue[RelayHttpReply | None]"] = field(
        default_factory=dict[str, "asyncio.Queue[RelayHttpReply | None]"]
    )
    preview_bucket: TokenBucket | None = None

    def current_host(self) -> Outbox | None:
        return self.host


class Rooms:
    def __init__(
        self,
        limits: RelayLimits,
        *,
        clock: Callable[[], float] = time.monotonic,
        proxy_hops: int = 0,
        entitlements: EntitlementWatch | None = None,
        require_account: bool = False,
        journal: Journal | None = None,
        room_keys: RoomKeys | None = None,
    ) -> None:
        # Requiring accounts with nothing to judge a certificate by would let everyone in, quietly.
        if require_account and entitlements is None:
            raise ValueError("require_account needs an EntitlementWatch")
        self._entitlements = entitlements
        self._require_account = require_account
        self.journal: Journal = journal or NoJournal()
        # Without a file, who holds a room is still kept for as long as the relay runs.
        self.room_keys = room_keys or RoomKeys()
        self._account_hosts: Counter[str] = Counter()
        self._limits = limits
        self._clock = clock
        self._proxy_hops = proxy_hops
        self._gate = PeerGate(limits, clock)
        self._rooms: dict[str, Room] = {}
        # Rooms with a host now; max_rooms bounds these, and KEPT_ROOMS_PER_HOSTED times it all.
        self._hosted = 0
        self._preview_peers = Throttle(
            limits.preview_requests_per_second, limits.preview_burst, clock
        )

    @property
    def room_count(self) -> int:
        self._sweep()
        return len(self._rooms)

    @property
    def guest_count(self) -> int:
        return sum(len(room.guests) for room in self._rooms.values())

    def _sweep(self) -> None:
        now = self._clock()
        for room_id, room in list(self._rooms.items()):
            if (
                room.host is None
                and not room.guests
                and room.vacated_at is not None
                and now - room.vacated_at >= self._limits.room_ttl_s
            ):
                del self._rooms[room_id]

    def _make_way(self) -> bool:
        """Room for one more room in all: past the bound, the room left longest ago that no
        signed-in host holds is forgotten. False when every kept room is hosted or held."""
        if len(self._rooms) < KEPT_ROOMS_PER_HOSTED * self._limits.max_rooms:
            return True
        idle = [
            (room.vacated_at or 0.0, room_id)
            for room_id, room in self._rooms.items()
            if room.host is None and not room.guests and self.room_keys.get(room_id) is None
        ]
        if not idle:
            return False
        del self._rooms[min(idle)[1]]
        return True

    def _peer(self, socket: WebSocket) -> str:
        return peer_of(
            socket.headers.get("x-forwarded-for"),
            socket.client.host if socket.client else None,
            self._proxy_hops,
        )

    async def serve_host(self, socket: WebSocket, room_id: str) -> None:
        await socket.accept()
        peer = self._peer(socket)
        if not self._gate.take(peer, host=True):
            await socket.close(CLOSE_RATE_LIMITED)
            return
        await self._serve_host(socket, room_id, peer)

    async def serve_guest(self, socket: WebSocket, room_id: str) -> None:
        await socket.accept()
        peer = self._peer(socket)
        if not self._gate.admit(peer, host=False):
            await socket.close(CLOSE_RATE_LIMITED, TOO_MANY_REASON)
            return
        try:
            await self._serve_guest(socket, room_id, peer)
        finally:
            self._gate.release(peer, host=False)

    async def _serve_host(self, socket: WebSocket, room_id: str, peer: str) -> None:
        if not self._gate.begin_opening(peer):
            await socket.close(CLOSE_RATE_LIMITED)
            return
        try:
            raw = await asyncio.wait_for(receive_text(socket), self._limits.opening_timeout_s)
            opening = RelayOpen.model_validate_json(raw)
            verifier = TokenVerifier.from_b64(opening.public_key)
        except (ValueError, WebSocketDisconnect, TimeoutError):
            with suppress(RuntimeError):
                await socket.close(CLOSE_BAD_OPEN)
            return
        finally:
            self._gate.end_opening(peer)
        if opening.room != room_id or not verifier.verify_proof(room_id.encode(), opening.proof):
            await socket.close(CLOSE_BAD_PROOF)
            return
        refusal, account = self._judge(opening, room_id, peer)
        if refusal is not None:
            await socket.close(*refusal)
            return
        if not self._hold(peer, account):
            await socket.close(CLOSE_RATE_LIMITED, self._too_many(account))
            return
        try:
            await self._host(socket, room_id, peer, opening, account)
        finally:
            self._release(peer, account)

    def _hold(self, peer: str, account: str | None) -> bool:
        """Counts a host against its account's rooms, or its address's without an account."""
        if account is None:
            return self._gate.hold(peer, host=True)
        if self._account_hosts[account] >= self._limits.max_rooms_per_account:
            return False
        self._account_hosts[account] += 1
        return True

    def _too_many(self, account: str | None) -> str:
        if account is None:
            most = self._limits.max_rooms_per_peer
            return f"one address shares {most} sessions at once without an account: close one first"
        most = self._limits.max_rooms_per_account
        return f"your account shares {most} sessions, the most at once: close one to others first"

    def _release(self, peer: str, account: str | None) -> None:
        if account is None:
            self._gate.release(peer, host=True)
            return
        self._account_hosts[account] -= 1
        if self._account_hosts[account] <= 0:
            del self._account_hosts[account]

    async def _host(
        self, socket: WebSocket, room_id: str, peer: str, opening: RelayOpen, account: str | None
    ) -> None:
        self._sweep()
        if room_id not in self._rooms:
            await self.room_keys.reread(room_id)
        room = self._rooms.get(room_id)
        fresh = room is None
        if room is None:
            # Only hosted rooms count: one whose host left is kept for it until the TTL, but
            # its opener's address or account no longer counts it, so neither should the relay.
            if self._hosted >= self._limits.max_rooms or not self._make_way():
                await socket.close(CLOSE_RATE_LIMITED)
                return
            # A room its signed-in host left is still that host's, past the TTL and a restart.
            held = self.room_keys.get(room_id)
            room = (
                Room(public_key=opening.public_key, account=account)
                if held is None
                else Room(public_key=held.key, account=held.account)
            )
        if room.public_key == opening.public_key:
            gone = CLOSE_ROOM_TAKEN
            if account is None and self._entitlements is not None and not self._entitlements.ready:
                # Its certificate cannot be judged yet, but it proved the key the room is held by.
                account = room.account
        elif self._succeed(room, opening, room_id):
            # Before the account is looked at: a room may go between two computers of one person,
            # and the old host has to hear that it was handed over, or it would come back for it.
            gone = CLOSE_HANDED_OVER
        elif account is not None and account == room.account and room.host is None:
            # The same account with a new key (the owner reinstalled), to a room nobody is hosting.
            gone = CLOSE_ROOM_TAKEN
        else:
            await socket.close(CLOSE_ROOM_TAKEN)
            return
        room.public_key, room.account = opening.public_key, account
        if fresh:
            self._rooms[room_id] = room
            log.info("relay.room_opened", room=room_id, peer=peer)
        if account is None:
            # A host without an account holds the room only while the relay remembers it.
            await self.room_keys.forget(room_id)
        else:
            await self.room_keys.hold(room_id, opening.public_key, account)
        if room.host is not None:
            room.host.close(gone)
            for waiting in room.requests.values():
                _abandon(waiting)
            room.requests.clear()
            # The new socket's host does not know these guests, so they reconnect and say hello.
            for connection_id in list(room.guests):
                self._drop(room, connection_id, CLOSE_NO_HOST)
        limits = self._limits
        if room.host is None:
            self._hosted += 1
        outbox = room.host = Outbox(socket, limits.host_queue, limits.host_queue_bytes)
        bucket = TokenBucket(limits.host_bytes_per_second, limits.host_burst_bytes)
        self.journal.record(
            "host_connected", room=room_id, host=room.public_key, peer=peer, account=account
        )
        try:
            while True:
                text = await receive_text(socket)
                if not bucket.take(len(text.encode())):
                    await socket.close(CLOSE_RATE_LIMITED, TOO_MUCH_REASON)
                    return
                message = RELAY_MESSAGES.validate_json(text)
                match message:
                    case RelayFrame(conn=connection_id, data=data):
                        guest = room.guests.get(connection_id)
                        if guest is not None and not guest.push(data):
                            self._drop(room, connection_id, CLOSE_SLOW)
                    case RelayClosed(conn=connection_id):
                        self._drop(room, connection_id, 1000, flush=True)
                    case RelayHttpReply(id=request_id):
                        waiting = room.requests.get(request_id)
                        if waiting is not None:
                            try:
                                waiting.put_nowait(message)
                            except asyncio.QueueFull:
                                room.requests.pop(request_id, None)
                                _abandon(waiting)
                            if message.end:
                                room.requests.pop(request_id, None)
                    case RelayOpen() | RelayHttpRequest():
                        pass
        except WebSocketDisconnect:
            pass
        except ValueError:
            # Not the protocol: a binary frame, or JSON that is not a relay message.
            with suppress(RuntimeError):
                await socket.close(CLOSE_BAD_OPEN)
        finally:
            outbox.stop()
            self.journal.record("host_left", room=room_id, host=room.public_key, peer=peer)
            if room.host is outbox:
                if room.account is not None:
                    # Counted from when it left, so a room open for weeks is not forgotten at once.
                    await self.room_keys.hold(room_id, room.public_key, room.account)
                room.host = None
                self._hosted -= 1
                room.vacated_at = self._clock()
                for waiting in room.requests.values():
                    _abandon(waiting)
                room.requests.clear()
                for connection_id in list(room.guests):
                    self._drop(room, connection_id, CLOSE_NO_HOST)

    def _succeed(self, room: Room, opening: RelayOpen, room_id: str) -> bool:
        """Gives the room to a new key when its current key said so, for this key and just now."""
        if opening.succession is None:
            return False
        try:
            verify_succession(
                opening.succession,
                room=room_id,
                current_key=room.public_key,
                new_key=opening.public_key,
                now=datetime.now(UTC),
            )
        except InvalidSuccession:
            return False
        room.public_key = opening.public_key
        log.info("relay.room_handed_over", room=room_id)
        # They were talking to the old host; the new one has not met them, so they come back.
        for connection_id in list(room.guests):
            self._drop(room, connection_id, CLOSE_HOST_CHANGED)
        return True

    def _judge(
        self, opening: RelayOpen, room_id: str, peer: str
    ) -> tuple[tuple[int, str] | None, str | None]:
        """Records what the host's certificate says and, on a relay that requires accounts, says
        whether to refuse it: a close code and the reason the host will read. Also gives the
        account of a valid certificate, for the journal. Without that requirement it never
        refuses and never raises."""
        if self._entitlements is None:
            return None, None
        try:
            outcome, claims = self._entitlements.check(opening)
        except Exception:
            log.exception("relay.entitlement_check_failed", room=room_id)
            return (REFUSALS[Outcome.UNVERIFIED] if self._require_account else None), None
        account = claims.account if outcome is Outcome.VALID and claims else None
        log.info(
            "relay.entitlement", room=room_id, peer=peer, outcome=outcome.value, account=account
        )
        if not self._require_account or outcome is Outcome.VALID:
            return None, account
        return REFUSALS.get(outcome, REFUSALS[Outcome.FORGED]), None

    async def _serve_guest(self, socket: WebSocket, room_id: str, peer: str) -> None:
        self._sweep()
        room = self._rooms.get(room_id)
        if room is None or room.host is None:
            await socket.close(CLOSE_NO_HOST)
            return
        if len(room.guests) >= self._limits.max_guests_per_room:
            await socket.close(CLOSE_RATE_LIMITED, NO_ROOM)
            return
        connection_id = f"g_{secrets.token_hex(8)}"
        outbox = room.guests[connection_id] = Outbox(
            socket, self._limits.guest_queue, self._limits.guest_queue_bytes
        )
        bucket = TokenBucket(self._limits.messages_per_second, self._limits.burst)
        seen = {"room": room_id, "host": room.public_key, "peer": peer, "conn": connection_id}
        self.journal.record("guest_joined", **seen)
        silence = self._limits.opening_timeout_s
        try:
            while True:
                # Who opens a connection and says nothing holds one of the room's places.
                text = await asyncio.wait_for(receive_text(socket), silence)
                silence = None
                if len(text.encode()) > self._limits.max_message_bytes:
                    await socket.close(CLOSE_TOO_LARGE)
                    return
                if not bucket.take():
                    await socket.close(CLOSE_RATE_LIMITED, TOO_MUCH_REASON)
                    return
                frame = RelayFrame(conn=connection_id, data=text).model_dump_json()
                if len(frame.encode()) > MAX_RELAY_FRAME_BYTES:
                    await socket.close(CLOSE_TOO_LARGE)
                    return
                # A guest the host or the relay closed says nothing more while its close goes out.
                if room.guests.get(connection_id) is not outbox:
                    continue
                host = room.current_host()
                if host is None or not host.push(frame):
                    await socket.close(CLOSE_NO_HOST)
                    return
        except WebSocketDisconnect:
            pass
        except (ValueError, TimeoutError):
            # Not the protocol: a binary frame, or nothing at all.
            with suppress(RuntimeError):
                await socket.close(CLOSE_BAD_OPEN)
        finally:
            outbox.stop()
            self.journal.record("guest_left", **seen)
            if room.guests.pop(connection_id, None) is not None and (host := room.current_host()):
                host.push(RelayClosed(conn=connection_id).model_dump_json())

    async def serve_preview(self, request: Request, room_id: str, under: str) -> Response:
        """Hands a browser's request for a host's preview to that host and streams its answer."""
        limits = self._limits
        room = self._rooms.get(room_id)
        if room is None or room.host is None or not _PREVIEW_SECRET.match(under):
            return PlainTextResponse("this preview is not shared right now", 404)
        # Previews open inside Plural; a page of its own here would pass for the relay's.
        if request.headers.get("sec-fetch-dest") == "document":
            return PlainTextResponse("previews open inside Plural", 403)
        if room.preview_bucket is None:
            room.preview_bucket = TokenBucket(
                limits.preview_requests_per_second, limits.preview_burst, self._clock
            )
        peer = peer_of(
            request.headers.get("x-forwarded-for"),
            request.client.host if request.client else None,
            self._proxy_hops,
        )
        if not room.preview_bucket.take() or not self._preview_peers.allow(peer):
            return PlainTextResponse("too many preview requests", 429)
        if len(room.requests) >= limits.max_preview_requests:
            return PlainTextResponse("the preview is busy, retry shortly", 503)
        body = bytearray()
        try:
            async with asyncio.timeout(limits.preview_timeout_s):
                async for chunk in request.stream():
                    body += chunk
                    if len(body) > limits.max_preview_body_bytes:
                        return PlainTextResponse("the request is too large for a preview", 413)
        except ClientDisconnect:
            return PlainTextResponse("", 499)
        except TimeoutError:
            return PlainTextResponse("the request's body did not come in time", 408)
        request_id = secrets.token_hex(8)
        target = request.url.path + (f"?{request.url.query}" if request.url.query else "")
        forwarded = RelayHttpRequest(
            id=request_id,
            method=request.method,
            path=target,
            headers=[
                (name, value)
                for name, value in request.headers.items()
                if name not in _FORWARDED_HEADERS
            ],
            body=base64.b64encode(body).decode(),
        )
        frame = forwarded.model_dump_json()
        if len(frame.encode()) > MAX_RELAY_FRAME_BYTES:
            return PlainTextResponse("the request is too large for a preview", 413)
        waiting: asyncio.Queue[RelayHttpReply | None] = asyncio.Queue(maxsize=64)
        room.requests[request_id] = waiting
        if not room.host.push(frame):
            room.requests.pop(request_id, None)
            return PlainTextResponse("the host is busy, retry shortly", 503)
        first = await self._next_part(room, request_id, waiting)
        if first is None:
            room.requests.pop(request_id, None)
            return PlainTextResponse("the host did not answer", 504)
        try:
            data = base64.b64decode(first.body, validate=True)
        except binascii.Error:
            room.requests.pop(request_id, None)
            return PlainTextResponse("the host sent a broken answer", 502)
        headers = _safe_preview_headers(first.headers, room_id)

        async def rest() -> AsyncIterator[bytes]:
            try:
                yield data
                if first.end:
                    return
                while (part := await self._next_part(room, request_id, waiting)) is not None:
                    yield base64.b64decode(part.body)
                    if part.end:
                        return
            finally:
                room.requests.pop(request_id, None)

        response = StreamingResponse(rest(), status_code=first.status or 502)
        response.raw_headers = [*response.raw_headers, *headers]
        return response

    async def _next_part(
        self, room: Room, request_id: str, waiting: "asyncio.Queue[RelayHttpReply | None]"
    ) -> RelayHttpReply | None:
        try:
            return await asyncio.wait_for(waiting.get(), self._limits.preview_timeout_s)
        except TimeoutError:
            room.requests.pop(request_id, None)
            return None

    def _drop(self, room: Room, connection_id: str, code: int, *, flush: bool = False) -> None:
        guest = room.guests.pop(connection_id, None)
        if guest is not None:
            guest.close(code, flush=flush)


def _abandon(waiting: "asyncio.Queue[RelayHttpReply | None]") -> None:
    """Ends a request whose answer will not come in full."""
    while not waiting.empty():
        waiting.get_nowait()
    waiting.put_nowait(None)


def _safe_preview_headers(
    headers: list[tuple[str, str]], room_id: str
) -> list[tuple[bytes, bytes]]:
    kept: list[tuple[bytes, bytes]] = []
    for name, value in headers:
        lowered = name.lower()
        if lowered in _UNSAFE_PREVIEW_HEADERS or "\n" in value or "\r" in value:
            continue
        # A cookie stays on its own room's previews.
        if lowered == "set-cookie" and not _cookie_in_room(value, room_id):
            continue
        kept.append((lowered.encode("latin-1"), value.encode("latin-1", "replace")))
    return kept


def _cookie_in_room(value: str, room_id: str) -> bool:
    attributes = [part.strip().lower() for part in value.split(";")[1:]]
    if any(part.startswith("domain") for part in attributes):
        return False
    paths = [part.split("=", 1)[1].strip() for part in attributes if part.startswith("path=")]
    return len(paths) == 1 and paths[0].startswith(f"/p/{room_id.lower()}/")
