"""Which listener a request arrived on (ADR 0022).

The daemon has two. The loopback port is reached by the web client, which proves itself with a
ticket. A socket in the user's own directory is reached only by the person at this computer.

An ASGI server fills in the scope of every request, so a wrapper around each listener can say where
a request came from, and nothing in a request can say it for itself. A request with no mark is read
as the web's, which is the safe way round."""

import hashlib
import hmac
import re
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


# Where an app asks the daemon to prove itself, and the header it sends a number of its own in.
PROOF_PATH: Final = "/door/proof"
NONCE_HEADER: Final = "x-plural-door-nonce"
_NONCE: Final = re.compile(rb"[A-Za-z0-9_-]{22,128}")
_PROOF_OF: Final = b"plural-door-proof:"


def door_proof(secret: str, nonce: bytes) -> str:
    """What only a holder of the secret can say about a number: the proof that the program
    behind a door's port is the daemon that wrote the door file."""
    return hmac.new(secret.encode(), _PROOF_OF + nonce, hashlib.sha256).hexdigest()


class Guarded:
    """Lets through only a request that carries the secret of the door file (ADR 0041).

    It stands in front of the local channel where that is a loopback port, which anyone on the
    computer can connect to. A request without the secret gets nothing of the app: not its
    routes, not which of them exist.

    The other way round, an app must know that the port is the daemon's before it sends the
    secret or anything else: a door file outlives a daemon that was killed, and another user's
    program can take the port it names. So the one thing answered without the secret is a
    proof: the app sends a number it just made, and gets back what only a holder of the secret
    can compute from it. That gives nothing to someone who lacks the secret, and a number is
    never used twice by an app, so an old answer is of no use."""

    def __init__(self, app: ASGIApp, header: str, secret: str) -> None:
        self._app = app
        self._header = header.lower().encode()
        self._secret = secret.encode()
        self._text = secret

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope.get("path") == PROOF_PATH:
            await self._prove(scope, send)
        elif scope["type"] == "lifespan" or self._knows(scope):
            await self._app(scope, receive, send)
        elif scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 4401})
        else:
            body = b'{"error":{"code":"no_secret","message":"this port is for Plural\'s own apps"}}'
            await send(
                {
                    "type": "http.response.start",
                    "status": 401,
                    "headers": [(b"content-type", b"application/json")],
                }
            )
            await send({"type": "http.response.body", "body": body})

    async def _prove(self, scope: Scope, send: Send) -> None:
        nonces = [
            value for name, value in scope.get("headers", ()) if name == NONCE_HEADER.encode()
        ]
        good = scope.get("method") == "GET" and len(nonces) == 1 and _NONCE.fullmatch(nonces[0])
        body = door_proof(self._text, nonces[0]).encode() if good else b""
        await send(
            {
                "type": "http.response.start",
                "status": 200 if good else 400,
                "headers": [
                    (b"content-type", b"text/plain"),
                    (b"cache-control", b"no-store"),
                    # The app takes an answer of a known size only; without it the server chunks.
                    (b"content-length", str(len(body)).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})

    def _knows(self, scope: Scope) -> bool:
        given = [value for name, value in scope.get("headers", ()) if name == self._header]
        # One header, compared in a time that does not depend on how much of it is right.
        return len(given) == 1 and hmac.compare_digest(given[0], self._secret)


def is_local(scope: Scope) -> bool:
    return scope.get(CHANNEL_KEY) == LOCAL
