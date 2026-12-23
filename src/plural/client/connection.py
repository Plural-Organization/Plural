import asyncio
import secrets
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from types import TracebackType
from typing import Self

from pydantic import ValidationError
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from plural.protocol.codec import encode_command
from plural.protocol.commands import Command
from plural.protocol.envelope import Envelope, ErrorCode, ErrorInfo, Kind
from plural.protocol.relay import USER_AGENT, plural_relay
from plural.protocol.sealed import SealData, SealWelcome
from plural.security.channel import ChannelError
from plural.security.room_channel import MAX_PLAIN_BYTES, Greeting, Met

MAX_MESSAGE_BYTES = 4 * 1024 * 1024
GREETING_TIMEOUT_S = 15.0


class CommandRejected(Exception):
    def __init__(self, error: ErrorInfo) -> None:
        super().__init__(f"{error.code}: {error.message}")
        self.error = error


class Wire:
    def __init__(self, socket: ClientConnection, *, room: str, met: Met | None = None) -> None:
        self._socket = socket
        self._room = room
        self._met = met
        # Sealed messages are counted: the one sealed first has to be sent first.
        self._sending = asyncio.Lock()
        self._pending: dict[str, asyncio.Future[Envelope]] = {}
        self._incoming: asyncio.Queue[Envelope | None] = asyncio.Queue()
        self._reader = asyncio.create_task(self._read())

    @classmethod
    async def open(cls, url: str, *, room: str, key: str | None) -> Self:
        """With the key of the room's host, everything is sealed for it (ADR 0037), and nothing is
        sent before it proves that key: `ChannelError` when it does not."""
        socket = await connect(
            plural_relay(url), max_size=MAX_MESSAGE_BYTES, user_agent_header=USER_AGENT
        )
        if key is None:
            return cls(socket, room=room)
        try:
            async with asyncio.timeout(GREETING_TIMEOUT_S):
                greeting = Greeting(room, key)
                await socket.send(greeting.hello.model_dump_json())
                welcome = SealWelcome.model_validate_json(await socket.recv())
            return cls(socket, room=room, met=greeting.finish(welcome))
        except ValidationError as error:
            await socket.close()
            raise ChannelError("that is not a host's answer") from error
        except BaseException:
            await socket.close()
            raise

    @property
    def host_key(self) -> str | None:
        """The key to know the room's host by from now on; None when nothing is sealed."""
        return None if self._met is None else self._met.host_key

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        trace: TracebackType | None,
    ) -> None:
        await self.close()

    async def request(self, command: Command, *, token: str | None, timeout: float = 15) -> None:
        envelope = encode_command(
            command,
            envelope_id=f"c_{secrets.token_hex(10)}",
            room=self._room,
            ts=datetime.now(UTC),
            token=token,
        )
        future: asyncio.Future[Envelope] = asyncio.get_running_loop().create_future()
        self._pending[envelope.id] = future
        try:
            await self._send(envelope.model_dump_json())
            ack = await asyncio.wait_for(future, timeout)
        finally:
            self._pending.pop(envelope.id, None)
            # The socket can close while the command is still being sent; the reader then fails
            # a future nobody awaits. Read its exception so asyncio does not log it.
            if future.done() and not future.cancelled():
                future.exception()
        if not ack.ok:
            raise CommandRejected(
                ack.error or ErrorInfo(code=ErrorCode.INTERNAL, message="rejected")
            )

    async def _send(self, text: str) -> None:
        if self._met is None:
            await self._socket.send(text)
            return
        if len(text.encode()) > MAX_PLAIN_BYTES:
            raise CommandRejected(
                ErrorInfo(code=ErrorCode.INVALID, message="that is too large to send")
            )
        async with self._sending:
            data = self._met.channel.seal(text)
            await self._socket.send(SealData(data=data).model_dump_json())

    def _plain(self, raw: str | bytes) -> str | bytes:
        if self._met is None:
            return raw
        try:
            return self._met.channel.open(SealData.model_validate_json(raw).data)
        except ValidationError as error:
            raise ChannelError("a message that is not sealed") from error

    async def envelopes(self) -> AsyncIterator[Envelope]:
        while (envelope := await self._incoming.get()) is not None:
            yield envelope

    async def close(self) -> None:
        self._reader.cancel()
        await self._socket.close()

    async def _read(self) -> None:
        lost = ConnectionError("connection closed")
        try:
            async for raw in self._socket:
                try:
                    envelope = Envelope.model_validate_json(self._plain(raw))
                except ValidationError:
                    continue
                if envelope.kind is Kind.ACK and envelope.re is not None:
                    future = self._pending.get(envelope.re)
                    if future is not None and not future.done():
                        future.set_result(envelope)
                else:
                    self._incoming.put_nowait(envelope)
        except ConnectionClosed as error:
            lost.__cause__ = error
        except ChannelError:
            # Not the host's words, or not in their order: someone stands in between.
            await self._socket.close()
        finally:
            self._incoming.put_nowait(None)
            for future in self._pending.values():
                if not future.done():
                    future.set_exception(lost)
