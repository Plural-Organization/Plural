"""Joins a browser to a computer of the same account, and carries what they say (ADR 0020).

The relay knows who each side is and nothing else: the computer shows its certificate and signs a
fresh challenge, the browser shows a ticket, and a connection is made only within one account.
What passes through is sealed between the two ends."""

import asyncio
import secrets
import time
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Final

import structlog
from starlette.websockets import WebSocket, WebSocketDisconnect

from plural.protocol.relay import MAX_RELAY_FRAME_BYTES, RELAY_MESSAGES, RelayClosed, RelayFrame
from plural.protocol.remote import (
    ComputerChallenge,
    ComputerConnect,
    ComputerOpen,
    ComputerReady,
    computer_challenge_message,
    machine_id,
)
from plural.relay.entitlements import EntitlementWatch
from plural.relay.limits import PeerGate, RelayLimits, TokenBucket, peer_of
from plural.relay.rooms import (
    CLOSE_ACCOUNT_INVALID,
    CLOSE_ACCOUNT_UNAVAILABLE,
    CLOSE_BAD_OPEN,
    CLOSE_BAD_PROOF,
    CLOSE_NO_HOST,
    CLOSE_RATE_LIMITED,
    CLOSE_ROOM_TAKEN,
    CLOSE_SLOW,
    CLOSE_TOO_LARGE,
    TOO_MUCH_REASON,
    Outbox,
    receive_text,
)
from plural.security.entitlement import InvalidEntitlement
from plural.security.identity import verify_signature
from plural.security.replay import ReplayGuard

MAX_DEVICES_PER_COMPUTER: Final = 8
TICKET_WINDOW: Final = timedelta(minutes=5)

log = structlog.get_logger(__name__)


@dataclass(slots=True)
class Computer:
    account: str
    outbox: Outbox
    devices: dict[str, Outbox] = field(default_factory=dict[str, Outbox])


class Computers:
    def __init__(
        self,
        limits: RelayLimits,
        entitlements: EntitlementWatch | None,
        *,
        clock: Callable[[], float] = time.monotonic,
        proxy_hops: int = 0,
    ) -> None:
        self._limits = limits
        self._entitlements = entitlements
        self._proxy_hops = proxy_hops
        self._gate = PeerGate(limits, clock)
        self._computers: dict[str, Computer] = {}
        self._tickets = ReplayGuard(TICKET_WINDOW)

    @property
    def count(self) -> int:
        return len(self._computers)

    def _peer(self, socket: WebSocket) -> str:
        return peer_of(
            socket.headers.get("x-forwarded-for"),
            socket.client.host if socket.client else None,
            self._proxy_hops,
        )

    async def serve_computer(self, socket: WebSocket, machine: str) -> None:
        await socket.accept()
        peer = self._peer(socket)
        if not self._gate.admit(peer, host=True):
            await socket.close(CLOSE_RATE_LIMITED)
            return
        try:
            await self._serve_computer(socket, machine)
        finally:
            self._gate.release(peer, host=True)

    async def serve_device(self, socket: WebSocket, machine: str) -> None:
        await socket.accept()
        peer = self._peer(socket)
        if not self._gate.admit(peer, host=False):
            await socket.close(CLOSE_RATE_LIMITED)
            return
        try:
            await self._serve_device(socket, machine)
        finally:
            self._gate.release(peer, host=False)

    async def _serve_computer(self, socket: WebSocket, machine: str) -> None:
        # Without an accounts service there is no telling whose computer or browser this is.
        verifier = None if self._entitlements is None else self._entitlements.verifier
        if verifier is None:
            await socket.close(CLOSE_ACCOUNT_UNAVAILABLE)
            return
        nonce = secrets.token_urlsafe(24)
        try:
            await socket.send_text(ComputerChallenge(nonce=nonce).model_dump_json())
            raw = await asyncio.wait_for(receive_text(socket), self._limits.opening_timeout_s)
            opening = ComputerOpen.model_validate_json(raw)
            proven = machine_id(opening.key) == machine and verify_signature(
                opening.key, computer_challenge_message(machine, nonce), opening.signature
            )
        except (ValueError, TimeoutError, WebSocketDisconnect):
            with suppress(RuntimeError):
                await socket.close(CLOSE_BAD_OPEN)
            return
        if not proven:
            await socket.close(CLOSE_BAD_PROOF)
            return
        try:
            claims = verifier.verify(opening.certificate, now=datetime.now(UTC))
        except InvalidEntitlement as error:
            if error.reason == "forged" and self._entitlements is not None:
                self._entitlements.suspect()
            await socket.close(CLOSE_ACCOUNT_INVALID)
            return
        if claims.key != opening.key:
            await socket.close(CLOSE_ACCOUNT_INVALID)
            return
        previous = self._computers.get(machine)
        if previous is None and len(self._computers) >= self._limits.max_rooms:
            await socket.close(CLOSE_RATE_LIMITED)
            return
        limits = self._limits
        computer = Computer(
            claims.account, Outbox(socket, limits.host_queue, limits.host_queue_bytes)
        )
        bucket = TokenBucket(limits.host_bytes_per_second, limits.host_burst_bytes)
        self._computers[machine] = computer
        if previous is not None:
            self._leave(previous, CLOSE_ROOM_TAKEN)
        log.info("relay.computer_online", machine=machine)
        # Said only now, so a computer knows it was let in.
        computer.outbox.push(ComputerReady().model_dump_json())
        try:
            while True:
                text = await receive_text(socket)
                if not bucket.take(len(text.encode())):
                    await socket.close(CLOSE_RATE_LIMITED, TOO_MUCH_REASON)
                    return
                message = RELAY_MESSAGES.validate_json(text)
                match message:
                    case RelayFrame(conn=connection, data=data):
                        device = computer.devices.get(connection)
                        if device is not None and not device.push(data):
                            self._drop(computer, connection, CLOSE_SLOW)
                    case RelayClosed(conn=connection):
                        self._drop(computer, connection, 1000, flush=True)
                    case _:
                        pass
        except (WebSocketDisconnect, RuntimeError):
            pass
        except ValueError:
            # Not the protocol: a binary frame, or JSON that is not a relay message.
            with suppress(RuntimeError):
                await socket.close(CLOSE_BAD_OPEN)
        finally:
            computer.outbox.stop()
            if self._computers.get(machine) is computer:
                del self._computers[machine]
                for connection in list(computer.devices):
                    self._drop(computer, connection, CLOSE_NO_HOST)

    async def _serve_device(self, socket: WebSocket, machine: str) -> None:
        verifier = None if self._entitlements is None else self._entitlements.verifier
        if verifier is None:
            await socket.close(CLOSE_ACCOUNT_UNAVAILABLE)
            return
        try:
            raw = await asyncio.wait_for(receive_text(socket), self._limits.opening_timeout_s)
            opening = ComputerConnect.model_validate_json(raw)
            now = datetime.now(UTC)
            claims = verifier.ticket(opening.ticket, now=now, audience="remote")
        except InvalidEntitlement as error:
            if error.reason == "forged" and self._entitlements is not None:
                self._entitlements.suspect()
            await socket.close(CLOSE_BAD_PROOF)
            return
        except (ValueError, TimeoutError, WebSocketDisconnect):
            with suppress(RuntimeError):
                await socket.close(CLOSE_BAD_OPEN)
            return
        if not self._tickets.fresh(claims.nonce, now, until=claims.exp):
            await socket.close(CLOSE_BAD_PROOF)
            return
        computer = self._computers.get(machine)
        # Someone else's computer answers as one that is not there.
        if computer is None or computer.account != claims.account:
            await socket.close(CLOSE_NO_HOST)
            return
        if len(computer.devices) >= MAX_DEVICES_PER_COMPUTER:
            await socket.close(CLOSE_RATE_LIMITED)
            return
        connection = f"d_{secrets.token_hex(8)}"
        outbox = computer.devices[connection] = Outbox(
            socket, self._limits.guest_queue, self._limits.guest_queue_bytes
        )
        outbox.push(ComputerReady().model_dump_json())
        bucket = TokenBucket(self._limits.messages_per_second, self._limits.burst)
        try:
            while True:
                text = await receive_text(socket)
                if len(text.encode()) > self._limits.max_message_bytes:
                    await socket.close(CLOSE_TOO_LARGE)
                    return
                if not bucket.take():
                    await socket.close(CLOSE_RATE_LIMITED)
                    return
                frame = RelayFrame(conn=connection, data=text).model_dump_json()
                if len(frame.encode()) > MAX_RELAY_FRAME_BYTES:
                    await socket.close(CLOSE_TOO_LARGE)
                    return
                # A device the computer or the relay closed says nothing more.
                if computer.devices.get(connection) is not outbox:
                    continue
                if not computer.outbox.push(frame):
                    await socket.close(CLOSE_NO_HOST)
                    return
        except (WebSocketDisconnect, RuntimeError):
            pass
        except ValueError:
            # Not the protocol: a binary frame, or JSON that is not a relay message.
            with suppress(RuntimeError):
                await socket.close(CLOSE_BAD_OPEN)
        finally:
            outbox.stop()
            if computer.devices.pop(connection, None) is not None:
                computer.outbox.push(RelayClosed(conn=connection).model_dump_json())

    def _drop(self, computer: Computer, connection: str, code: int, *, flush: bool = False) -> None:
        outbox = computer.devices.pop(connection, None)
        if outbox is not None:
            outbox.close(code, flush=flush)

    def _leave(self, computer: Computer, code: int) -> None:
        for connection in list(computer.devices):
            self._drop(computer, connection, CLOSE_NO_HOST)
        computer.outbox.close(code)
