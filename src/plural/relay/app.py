import time
from collections.abc import AsyncGenerator, Callable, Collection
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import aiosqlite
import structlog
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse, RedirectResponse, Response
from starlette.routing import Route, WebSocketRoute
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.websockets import WebSocket

from plural.relay.computers import Computers
from plural.relay.entitlements import EntitlementWatch
from plural.relay.gate import ClientGate, preview_of
from plural.relay.journal import SqliteJournal
from plural.relay.limits import RelayLimits
from plural.relay.room_keys import RoomKeys
from plural.relay.rooms import Rooms

log = structlog.get_logger(__name__)

# How long a starting relay waits for the accounts key before it takes anyone in. Without the key it
# cannot tell whose a host is, and it turns computers away. An accounts service that is down does
# not keep the relay down.
KEY_PATIENCE_S = 10.0


class OutsidePreviews:
    """Runs a middleware for everything but previews, which answer their own CORS as the app."""

    def __init__(self, app: ASGIApp, *, middleware: Callable[..., ASGIApp], **options: Any) -> None:
        self._app = app
        self._wrapped = middleware(app, **options)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        inner = self._app if str(scope.get("path", "")).startswith("/p/") else self._wrapped
        await inner(scope, receive, send)


PREVIEW_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]


async def _open_room_keys(path: Path) -> RoomKeys | None:
    """A file that cannot be opened leaves the relay running, holding rooms in memory only."""
    try:
        return await RoomKeys.open(path)
    except (OSError, aiosqlite.Error):
        log.exception("relay.room_keys_unavailable", path=str(path))
        return None


def create_app(
    limits: RelayLimits | None = None,
    *,
    proxy_hops: int = 0,
    clock: Callable[[], float] = time.monotonic,
    clients_only: bool = False,
    web_origins: Collection[str] = (),
    accounts_url: str | None = None,
    entitlements: EntitlementWatch | None = None,
    require_account: bool = False,
    journal: Path | None = None,
    room_keys: Path | None = None,
) -> Starlette:
    # With an accounts service named, the relay reads each host's certificate and logs what it
    # finds. It turns no one away.
    if entitlements is None and accounts_url:
        entitlements = EntitlementWatch(accounts_url)
    # Refusing hosts without an account needs an accounts service to judge their certificates.
    if require_account and entitlements is None:
        raise ValueError("require_account needs an accounts service (accounts_url)")
    rooms = Rooms(
        limits or RelayLimits(),
        proxy_hops=proxy_hops,
        clock=clock,
        entitlements=entitlements,
        require_account=require_account,
    )

    computers = Computers(limits or RelayLimits(), entitlements, clock=clock, proxy_hops=proxy_hops)

    async def computer_socket(socket: WebSocket) -> None:
        await computers.serve_computer(socket, str(socket.path_params["machine"]))

    async def device_socket(socket: WebSocket) -> None:
        await computers.serve_device(socket, str(socket.path_params["machine"]))

    async def healthz(_: Request) -> JSONResponse:
        # A client asks before it opens a room, so it can say "sign in" instead of failing later.
        return JSONResponse({"ok": True, **({"accounts": "required"} if require_account else {})})

    async def metrics(_: Request) -> JSONResponse:
        counts: dict[str, Any] = {
            "rooms": rooms.room_count,
            "guests": rooms.guest_count,
        }
        if entitlements is not None:
            counts["entitlements"] = dict(entitlements.counts)
            counts["computers"] = computers.count
        return JSONResponse(counts)

    async def host_socket(socket: WebSocket) -> None:
        await rooms.serve_host(socket, str(socket.path_params["room"]))

    async def guest_socket(socket: WebSocket) -> None:
        await rooms.serve_guest(socket, str(socket.path_params["room"]))

    async def preview(request: Request) -> Response:
        params = request.path_params
        return await rooms.serve_preview(request, str(params["room"]), str(params["rest"]))

    async def from_preview(request: Request) -> Response:
        # A preview's page asks for `/assets/app.js` from the relay's root; its own address
        # (the referer) says which preview it belongs to.
        prefix = preview_of(request.headers.get("referer"), request.url.netloc)
        if prefix is None:
            return PlainTextResponse("not found", 404)
        query = f"?{request.url.query}" if request.url.query else ""
        return RedirectResponse(prefix + request.url.path + query, 307)

    @asynccontextmanager
    async def lifespan(_: Starlette) -> AsyncGenerator[None]:
        kept = None if journal is None else await SqliteJournal.open(journal)
        if kept is not None:
            rooms.journal = kept
        holders = None if room_keys is None else await _open_room_keys(room_keys)
        if holders is not None:
            rooms.room_keys = holders
        if entitlements is not None:
            entitlements.start()
        try:
            if entitlements is not None:
                await entitlements.asked(KEY_PATIENCE_S)
            yield
        finally:
            if entitlements is not None:
                await entitlements.stop()
            if kept is not None:
                await kept.close()
            if holders is not None:
                await holders.close()

    return Starlette(
        # Any page may ask `/healthz`; nothing here is sent with cookies. The ngrok header gets a
        # page past ngrok's browser warning.
        middleware=[
            *([Middleware(ClientGate, origins=web_origins)] if clients_only else []),
            Middleware(
                OutsidePreviews,
                middleware=CORSMiddleware,
                allow_origins=["*"],
                allow_methods=["GET", "POST", "DELETE"],
                allow_headers=["authorization", "content-type", "ngrok-skip-browser-warning"],
                max_age=600,
            ),
        ],
        routes=[
            Route("/healthz", healthz),
            Route("/metrics", metrics),
            WebSocketRoute("/computer/{machine}", computer_socket),
            WebSocketRoute("/computer/{machine}/device", device_socket),
            WebSocketRoute("/host/{room}", host_socket),
            WebSocketRoute("/{room}", guest_socket),
            Route("/p/{room}/{rest:path}", preview, methods=PREVIEW_METHODS),
            Route("/{rest:path}", from_preview, methods=PREVIEW_METHODS),
        ],
        lifespan=lifespan,
    )
