"""One device's connection to this computer: the handshake, pairing when it is asked for, and the
requests that follow (ADR 0020). Nothing here trusts the relay that carries the messages."""

import asyncio
import hmac
from collections.abc import Callable
from contextlib import suppress
from typing import Final, NoReturn, cast

import structlog
from pydantic import ValidationError

from plural import __version__
from plural.daemon.confirm import Confirm, ConfirmUnavailable
from plural.daemon.operations import Problem
from plural.daemon.remote.commands import RemoteCommands
from plural.daemon.remote.store import Pending, RemoteStore, RemoteStoreError
from plural.protocol.remote import (
    FROM_DEVICE,
    REMOTE_VERSION,
    PairProof,
    RemoteAccepted,
    RemoteError,
    RemoteHello,
    RemoteProof,
    RemoteRefused,
    RemoteRequest,
    RemoteResponse,
    RemoteSealed,
    RemoteWelcome,
)
from plural.security.channel import Channel, ChannelError, Ephemeral, Transcript, pair_mac
from plural.security.identity import verify_signature
from plural.security.tokens import TokenSigner

HANDSHAKE_TIMEOUT_S: Final = 30.0
DECISION_TIMEOUT_S: Final = 125.0
DECISION_POLL_S: Final = 0.5
MAX_RUNNING_REQUESTS: Final = 4

log = structlog.get_logger(__name__)


class Closed(Exception):
    """The connection is over; what is queued for the device still goes out first."""


class Connection:
    def __init__(
        self,
        *,
        machine: str,
        signer: TokenSigner,
        store: RemoteStore,
        commands: RemoteCommands,
        confirm: Confirm,
        send: Callable[[str], None],
        name: str,
        computer: str,
        on_room: Callable[[str, str], None],
    ) -> None:
        self._machine = machine
        self._signer = signer
        self._store = store
        self._commands = commands
        self._confirm = confirm
        self._send = send
        self._name = name
        self._computer = computer
        self._on_room = on_room
        self.inbox: asyncio.Queue[str] = asyncio.Queue(maxsize=64)
        # The paired device's key, once it has proven it holds it.
        self.device: str | None = None
        self._channel: Channel | None = None
        self._running: set[asyncio.Task[None]] = set()

    async def serve(self) -> None:
        try:
            async with asyncio.timeout(HANDSHAKE_TIMEOUT_S):
                hello, transcript = await self._greet()
                proof = await self._proof(hello, transcript)
            await self._admit(hello.device, transcript, proof.pair)
            while True:
                await self._request(await self.inbox.get())
        except RemoteStoreError as error:
            log.error("remote.store_damaged", error=str(error))
            with suppress(Closed):
                self._refuse("unavailable", "remote access on the computer needs repair")
        except (Closed, ChannelError, ValidationError, TimeoutError) as error:
            log.info("remote.connection_closed", reason=type(error).__name__)
        finally:
            for task in self._running:
                task.cancel()

    async def _greet(self) -> tuple[RemoteHello, Transcript]:
        hello = FROM_DEVICE.validate_json(await self.inbox.get())
        if not isinstance(hello, RemoteHello) or hello.v != REMOTE_VERSION:
            raise Closed
        mine = Ephemeral()
        transcript = Transcript(
            machine=self._machine,
            device=hello.device,
            computer=self._signer.verifier.public_b64(),
            device_ephemeral=hello.ephemeral,
            computer_ephemeral=mine.public_b64,
        )
        self._channel = Channel.derive(mine.shared(hello.ephemeral), transcript, "daemon")
        self._send(
            RemoteWelcome(
                ephemeral=mine.public_b64,
                signature=self._signer.prove(transcript.to_sign("daemon")),
            ).model_dump_json()
        )
        return hello, transcript

    async def _proof(self, hello: RemoteHello, transcript: Transcript) -> RemoteProof:
        proof = FROM_DEVICE.validate_json(await self.inbox.get())
        if not isinstance(proof, RemoteProof) or not verify_signature(
            hello.device, transcript.to_sign("device"), proof.signature
        ):
            raise Closed
        return proof

    async def _admit(self, device: str, transcript: Transcript, pair: PairProof | None) -> None:
        state = self._store.load()
        if not state.enabled:
            self._refuse("off", "remote access is off on this computer")
        if state.device(device) is None:
            if pair is None:
                self._refuse("not_paired", "this device is not paired with the computer")
            await self._pair(device, transcript, pair)
        self.device = device
        self._seal(RemoteAccepted(computer=self._computer, version=__version__).model_dump_json())

    async def _pair(self, device: str, transcript: Transcript, pair: PairProof) -> None:
        offer = self._store.offer()
        if offer is None or not hmac.compare_digest(
            pair_mac(offer.secret, transcript, pair.name).encode(), pair.mac.encode()
        ):
            self._refuse("bad_offer", "that pairing code is wrong, used or expired")
        if not self._store.spend_offer(offer.secret):
            self._refuse("bad_offer", "that pairing code is wrong, used or expired")
        # A name is shown in a question: nothing in it may pose as part of the question.
        name = " ".join("".join(c for c in pair.name if c.isprintable()).split()) or "device"
        fingerprint = device[:8]
        if offer.confirm == "dialog":
            try:
                allowed = await self._confirm.ask(
                    f'Give the device "{name}" ({fingerprint}) host rights on this computer? '
                    "It will be you in every session here and can control Plural, but cannot "
                    "turn on danger mode. The name is what the device says it is."
                )
            except ConfirmUnavailable as error:
                self._refuse("no_confirm", str(error))
        else:
            self._store.ask(Pending(key=device, name=name))
            allowed = await self._decided(device)
        self._store.close_pairing()
        if not allowed:
            self._refuse("denied", "the computer refused this device")
        try:
            self._store.add_device(device, name)
        except RemoteStoreError as error:
            self._refuse("too_many", str(error))
        log.info("remote.device_paired", name=name)

    async def _decided(self, device: str) -> bool:
        with suppress(TimeoutError):
            async with asyncio.timeout(DECISION_TIMEOUT_S):
                # The answer is a file another process writes: there is nothing to wait on.
                while (found := self._store.decision(device)) is None:  # noqa: ASYNC110
                    await asyncio.sleep(DECISION_POLL_S)
                return found.allow
        return False

    async def _request(self, raw: str) -> None:
        message = FROM_DEVICE.validate_json(raw)
        if not isinstance(message, RemoteSealed) or self._channel is None:
            raise Closed
        request = RemoteRequest.model_validate_json(self._channel.open(message.data))
        # Read again for every request, so a revoke or "off" holds at once.
        state = self._store.load()
        if not state.enabled or self.device is None or state.device(self.device) is None:
            self._refuse("revoked", "this device may no longer control the computer")
        if len(self._running) >= MAX_RUNNING_REQUESTS:
            self._answer(request.id, error=RemoteError(code="busy", message="wait a moment"))
            return
        task = asyncio.create_task(self._run(request))
        self._running.add(task)
        task.add_done_callback(self._running.discard)

    async def _run(self, request: RemoteRequest) -> None:
        try:
            result = await self._commands.run(request.op, request.args, name=self._name)
        except Problem as problem:
            self._answer(request.id, error=RemoteError(code=problem.code, message=str(problem)))
        except Exception:
            log.exception("remote.request_failed", op=request.op)
            self._answer(request.id, error=RemoteError(code="failed", message="it did not work"))
        else:
            self._remember(result)
            self._answer(request.id, result=result)

    def _remember(self, result: dict[str, object]) -> None:
        """Which rooms this device was given a host link to, so revoking it can stop them."""
        listed = result.get("rooms")
        rooms = cast("list[dict[str, object]]", listed) if isinstance(listed, list) else [result]
        for item in rooms:
            if "host_link" in item and self.device is not None:
                self._on_room(self.device, str(item.get("room")))

    def _answer(
        self, request_id: str, *, result: object = None, error: RemoteError | None = None
    ) -> None:
        response = RemoteResponse.model_validate(
            {"id": request_id, "result": result, "error": error}
        )
        self._seal(response.model_dump_json())

    def _seal(self, text: str) -> None:
        # Sealing and queueing happen together, so messages leave in the order of their nonces.
        if self._channel is not None:
            self._send(RemoteSealed(data=self._channel.seal(text)).model_dump_json())

    def _refuse(self, code: str, message: str) -> NoReturn:
        self._seal(RemoteRefused(code=code, message=message).model_dump_json())
        raise Closed
