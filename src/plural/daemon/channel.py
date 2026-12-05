"""Which listener a request arrived on (ADR 0022).

The daemon has two. The loopback port is reached by the web client, which proves itself with a
ticket. A socket in the user's own directory is reached only by the person at this computer.

An ASGI server fills in the scope of every request, so a wrapper around each listener can say where
a request came from, and nothing in a request can say it for itself. A request with no mark is read
as the web's, which is the safe way round."""

from typing import Final

from starlette.types import ASGIApp, Receive, Scope, Send

CHANNEL_KEY: Final = "plural.channel"
LOCAL: Final = "local"
WEB: Final = "web"


class Channel:
    def __init__(self, app: ASGIApp, name: str) -> None:
        self._app = app
        self._name = name

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "lifespan":
            # Always set here, so a value that came from anywhere else is overwritten.
            scope = {**scope, CHANNEL_KEY: self._name}
        await self._app(scope, receive, send)


def is_local(scope: Scope) -> bool:
    return scope.get(CHANNEL_KEY) == LOCAL
