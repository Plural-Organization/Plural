"""Runs the daemon's two listeners over one app (ADR 0022): the loopback port for the web client
and, when it can be offered, the socket for the person at this computer."""

import asyncio
import contextlib
import socket
from collections.abc import Awaitable, Callable, Generator
from pathlib import Path
from typing import Final

import structlog
import uvicorn
from starlette.types import ASGIApp

from plural.daemon.channel import LOCAL, WEB, Channel, Guarded
from plural.daemon.local import DOOR_HEADER, Door, LocalSocketError, listen, release

log = structlog.get_logger(__name__)

# How long a daemon that ends lets answers in progress finish. The app keeps calls open that wait
# up to half a minute for news, and an update would stand still for as long.
LAST_ANSWERS_S: Final = 2


class _Port(uvicorn.Server):
    """The server for the loopback port. It runs the app's start-up and shutdown and handles the
    signals. The socket's server is stopped before it closes, so no request finds the app half shut.
    """

    def __init__(self, config: uvicorn.Config, before_shutdown: Callable[[], Awaitable[None]]):
        super().__init__(config)
        self.up = asyncio.Event()
        self._before_shutdown = before_shutdown

    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        await super().startup(sockets=sockets)
        self.up.set()

    async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
        await self._before_shutdown()
        await super().shutdown(sockets=sockets)


class _Socket(uvicorn.Server):
    @contextlib.contextmanager
    def capture_signals(self) -> Generator[None]:
        yield


class DaemonServer:
    def __init__(
        self,
        app: ASGIApp,
        *,
        port: int,
        socket_path: Path | None = None,
        log_level: str = "warning",
    ) -> None:
        self._app = app
        self._path = socket_path
        self._level = log_level
        self._web = _Port(
            uvicorn.Config(
                Channel(app, WEB),
                host="127.0.0.1",
                port=port,
                log_level=log_level,
                proxy_headers=False,
                timeout_graceful_shutdown=LAST_ANSWERS_S,
            ),
            self._stop_socket,
        )
        self._local: _Socket | None = None
        self._local_task: asyncio.Task[None] | None = None
        self._door: Door | None = None
        self._opened = False
        # Why the socket is not offered, when it is not; the daemon runs without it.
        self.local_error: str | None = None

    @property
    def socket_path(self) -> Path | None:
        return self._path

    @property
    def started(self) -> bool:
        return self._web.started and (self._local is None or self._local.started)

    def stop(self) -> None:
        self._web.should_exit = True

    def open_socket(self) -> None:
        """Offers the socket, if it can be; says why not in `local_error`. Safe to call twice."""
        if self._path is None or self._opened:
            return
        self._opened = True
        try:
            self._door = listen(self._path)
        except LocalSocketError as error:
            self.local_error = str(error)
            log.warning("daemon.no_local_socket", error=str(error))

    async def serve(self) -> None:
        self.open_socket()
        web = asyncio.create_task(self._web.serve())
        up = asyncio.create_task(self._web.up.wait())
        try:
            await asyncio.wait({web, up}, return_when=asyncio.FIRST_COMPLETED)
            up.cancel()
            if self._web.started and self._door is not None:
                local: ASGIApp = Channel(self._app, LOCAL)
                if self._door.secret is not None:
                    # A port, not a socket: the secret is what tells this person's apps apart.
                    local = Guarded(local, DOOR_HEADER, self._door.secret)
                self._local = _Socket(
                    uvicorn.Config(
                        local,
                        log_level=self._level,
                        lifespan="off",
                        proxy_headers=False,
                        timeout_graceful_shutdown=LAST_ANSWERS_S,
                    )
                )
                self._local_task = asyncio.create_task(self._local.serve(sockets=[self._door.sock]))
            await web
        finally:
            up.cancel()
            await self._stop_socket()
            if self._door is not None:
                self._door.sock.close()
                if self._path is not None:
                    release(self._path)

    async def _stop_socket(self) -> None:
        if self._local is not None:
            self._local.should_exit = True
        if self._local_task is not None:
            await self._local_task
