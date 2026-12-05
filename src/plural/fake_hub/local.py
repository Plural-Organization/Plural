"""What it takes to point real apps on this computer at the fake hub: a computer signed in to it,
and the parts of the accounts service a browser page asks for. Nothing here proves anything, so
it is for loopback and throwaway data only.
"""

import json
import secrets
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from plural.host.account import AccountStore, Entitlement
from plural.protocol.entitlement import EntitlementClaims
from plural.protocol.ticket import TicketClaims
from plural.security.tokens import b64encode

ACCOUNT_HEADER = b"x-plural-fake-account"


def link_computer(data: Path, hub_url: str, account: str = "a_dev") -> None:
    """Signs the computer whose data is in `data` in to the hub at `hub_url`. A computer signed
    in anywhere else is left as it is."""
    store = AccountStore(data)
    held = store.load()
    if held is not None and held.accounts != hub_url:
        raise ValueError(f"{store.path} is signed in to {held.accounts}: use another directory")
    now = datetime.now(UTC)
    claims = EntitlementClaims(
        account=account,
        key=store.signer().verifier.public_b64(),
        iat=now,
        exp=now + timedelta(days=30),
    )
    certificate = f"{b64encode(claims.model_dump_json().encode())}.{b64encode(b'unchecked')}"
    store.save(
        Entitlement(
            accounts=hub_url,
            email=f"{account}@example.com",
            certificate=certificate,
            expires_at=claims.exp,
        )
    )


class _Page:
    """A browser page from one of `origins` counts as signed in as `account`."""

    def __init__(self, app: Starlette, origins: tuple[str, ...], account: str) -> None:
        self._app = app
        self._origins = origins
        self._account = account

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        headers = dict(scope.get("headers", ()))
        if scope["type"] != "http" or headers.get(b"origin", b"").decode() not in self._origins:
            await self._app(scope, receive, send)
        elif scope["path"] == "/me":
            email = f"{self._account}@example.com"
            me: dict[str, Any] = {
                "id": self._account,
                "email": email,
                "name": email,
                "machines": [],
            }
            await JSONResponse(me)(scope, receive, send)
        elif scope["path"] == "/tickets":
            await (await self._ticket(Request(scope, receive)))(scope, receive, send)
        else:
            if b"authorization" not in headers and ACCOUNT_HEADER not in headers:
                added = (ACCOUNT_HEADER, self._account.encode())
                scope = {**scope, "headers": [*scope["headers"], added]}
            await self._app(scope, receive, send)

    async def _ticket(self, request: Request) -> JSONResponse:
        raw = await request.body()
        asked: dict[str, Any] = json.loads(raw) if raw else {}
        now = datetime.now(UTC)
        claims = TicketClaims(
            aud=asked.get("aud", "daemon"),
            account=self._account,
            nonce=secrets.token_hex(8),
            iat=now,
            exp=now + timedelta(seconds=60),
        )
        body = claims.model_dump_json().encode()
        key = self._app.state.hub.key
        return JSONResponse({"ticket": f"{b64encode(body)}.{b64encode(key.sign(body))}"})


def for_browser(app: Starlette, origins: tuple[str, ...], account: str) -> ASGIApp:
    return CORSMiddleware(
        _Page(app, origins, account),
        allow_origins=origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["authorization", "content-type", "idempotency-key"],
    )
