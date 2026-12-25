"""The daemon's outbound channel to a relay, through which paired devices reach this computer
(ADR 0020). It is open only while remote access is on, and no port is opened for it."""

import asyncio
import socket
from collections.abc import Awaitable, Callable
from contextlib import suppress
from typing import Final

import structlog
from pydantic import ValidationError
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import InvalidStatus, WebSocketException

from plural.daemon.confirm import Confirm
from plural.daemon.operations import Operations
from plural.daemon.remote.commands import RemoteCommands
from plural.daemon.remote.connection import Connection
from plural.daemon.remote.store import RemoteStore, RemoteStoreError
from plural.protocol.relay import (
    HOST_MAX_MESSAGE_BYTES,
    RELAY_MESSAGES,
    USER_AGENT,
    RelayClosed,
    RelayFrame,
)
from plural.protocol.remote import (
    ComputerChallenge,
    ComputerOpen,
    ComputerReady,
    computer_challenge_message,
    machine_id,
)
from plural.security.tokens import TokenSigner

POLL_S: Final = 2.0
MAX_CONNECTIONS: Final = 8
MAX_DELAY_S: Final = 30.0
# A relay that has no such address is older than remote control: no use asking every second.
UNSUPPORTED_DELAY_S: Final = 300.0
# A stay this long was a good one: the next try after it comes at once. Two copies of one computer
# push each other out much sooner, and their tries keep growing apart.
STEADY_S: Final = 30.0
MAX_MESSAGE_BYTES: Final = HOST_MAX_MESSAGE_BYTES

log = structlog.get_logger(__name__)


def computer_name() -> str:
    return socket.gethostname().removesuffix(".local")[:60] or "computer"


class RemoteLink:
    def __init__(
        self,
        *,
        store: RemoteStore,
        operations: Operations,
        confirm: Confirm,
        signer: Callable[[], TokenSigner],
        certificate: Callable[[], Awaitable[str | None]],
        relay: Callable[[], str],
        owner: Callable[[], str],
        poll_s: float = POLL_S,
    ) -> None:
        self._store = store
        self._commands = RemoteCommands(operations, store)
        self._confirm = confirm
        self._signer = signer
        self._certificate = certificate
        self._relay = relay
        self._owner = owner
        self._poll_s = poll_s
        self.connected = False
        # When the relay let this computer in on the latest try; None when it did not.
        self._let_in_at: float | None = None
        self._open: dict[str, tuple[Connection, asyncio.Task[None]]] = {}

    async def serve(self) -> None:
        loop = asyncio.get_running_loop()
        enforcing = asyncio.create_task(self._enforce())
        delay = 0.5
        try:
            while True:
                if not self._enabled():
                    await asyncio.sleep(self._poll_s)
                    delay = 0.5
                    continue
                self._let_in_at = None
                try:
                    await self._session()
                except InvalidStatus as error:
                    status = error.response.status_code
                    log.warning("remote.relay_refused", status=status)
                    # A 5xx is the proxy's word that the relay is away, as while it is replaced.
                    if status < 500:
                        delay = UNSUPPORTED_DELAY_S
                except (OSError, WebSocketException, ValidationError, TimeoutError) as error:
                    log.warning("remote.disconnected", error=str(error))
                # However the stay ended: a relay that is being replaced closes with an error code.
                if self._let_in_at is not None and loop.time() - self._let_in_at >= STEADY_S:
                    delay = 0.5
                await asyncio.sleep(delay)
                delay = min(delay * 2, MAX_DELAY_S)
        finally:
            enforcing.cancel()

    def _enabled(self) -> bool:
        try:
            return self._store.load().enabled
        except RemoteStoreError as error:
            log.error("remote.store_damaged", error=str(error))
            return False

    async def _session(self) -> None:
        """One stay on the relay."""
        signer = self._signer()
        certificate = await self._certificate()
        if certificate is None:
            log.warning("remote.not_linked")
            return
        key = signer.verifier.public_b64()
        machine = machine_id(key)
        url = f"{self._relay().rstrip('/')}/computer/{machine}"
        async with connect(url, user_agent_header=USER_AGENT, max_size=MAX_MESSAGE_BYTES) as ws:
            challenge = ComputerChallenge.model_validate_json(await asyncio.wait_for(ws.recv(), 10))
            await ws.send(
                ComputerOpen(
                    key=key,
                    certificate=certificate,
                    signature=signer.prove(computer_challenge_message(machine, challenge.nonce)),
                ).model_dump_json()
            )
            # A relay that refuses closes instead, and the next try waits longer.
            ComputerReady.model_validate_json(await asyncio.wait_for(ws.recv(), 10))
            self.connected = True
            self._let_in_at = asyncio.get_running_loop().time()
            outbox: asyncio.Queue[str] = asyncio.Queue(maxsize=1024)
            tasks = [
                asyncio.create_task(self._pump(ws, outbox)),
                asyncio.create_task(self._leave_when_off(ws)),
            ]
            try:
                async for raw in ws:
                    self._route(raw, machine, signer, outbox)
            finally:
                self.connected = False
                for task in [*tasks, *(task for _, task in self._open.values())]:
                    task.cancel()
                self._open.clear()

    async def _pump(self, ws: ClientConnection, outbox: "asyncio.Queue[str]") -> None:
        with suppress(WebSocketException, OSError):
            while True:
                await ws.send(await outbox.get())

    async def _leave_when_off(self, ws: ClientConnection) -> None:
        # `plural remote off` is another process writing a file: there is nothing to wait on.
        while self._enabled():  # noqa: ASYNC110
            await asyncio.sleep(self._poll_s)
        await ws.close()

    def _route(
        self,
        raw: str | bytes,
        machine: str,
        signer: TokenSigner,
        outbox: "asyncio.Queue[str]",
    ) -> None:
        message = RELAY_MESSAGES.validate_json(raw)

        def tell(text: str) -> None:
            # A relay that stopped reading loses the message; the device's channel then fails
            # to open the next one and it connects again.
            with suppress(asyncio.QueueFull):
                outbox.put_nowait(text)

        match message:
            case RelayFrame(conn=conn, data=data):
                entry = self._open.get(conn)
                if entry is None:
                    if len(self._open) >= MAX_CONNECTIONS:
                        tell(RelayClosed(conn=conn).model_dump_json())
                        return
                    entry = self._accept(conn, machine, signer, tell)
                try:
                    entry[0].inbox.put_nowait(data)
                except asyncio.QueueFull:
                    entry[1].cancel()
            case RelayClosed(conn=conn):
                gone = self._open.pop(conn, None)
                if gone is not None:
                    gone[1].cancel()
            case _:
                pass

    def _accept(
        self, conn: str, machine: str, signer: TokenSigner, tell: Callable[[str], None]
    ) -> tuple[Connection, "asyncio.Task[None]"]:
        connection = Connection(
            machine=machine,
            signer=signer,
            store=self._store,
            commands=self._commands,
            confirm=self._confirm,
            send=lambda text: tell(RelayFrame(conn=conn, data=text).model_dump_json()),
            name=self._owner(),
            computer=computer_name(),
        )
        task = asyncio.create_task(connection.serve())

        def ended(done: "asyncio.Task[None]") -> None:
            if self._open.pop(conn, None) is not None:
                tell(RelayClosed(conn=conn).model_dump_json())
            if not done.cancelled() and (error := done.exception()) is not None:
                log.error("remote.connection_failed", error=str(error))

        task.add_done_callback(ended)
        entry = self._open[conn] = (connection, task)
        return entry

    async def _enforce(self) -> None:
        while True:
            await asyncio.sleep(self._poll_s)
            try:
                await self.drop_revoked()
            except RemoteStoreError as error:
                log.error("remote.store_damaged", error=str(error))

    async def drop_revoked(self) -> None:
        """Closes a revoked device's connections. Its rooms keep running: the hosts shut the
        device out themselves, since its tokens there are bound to its key (ADR 0039)."""
        state, now = self._store.load(), self._store.now()
        for connection, task in list(self._open.values()):
            if connection.device is not None and not state.paired(connection.device, now):
                # Its end tells the relay, which hangs up on the device.
                task.cancel()
