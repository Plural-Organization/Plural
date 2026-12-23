"""What it takes to point real apps on this computer at the fake hub: a computer signed in to it,
and the parts of the accounts service a browser page asks for. Nothing here proves anything, so
it is for loopback and throwaway data only.
"""

import json
import secrets
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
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


def link_computer(
    data: Path, hub_url: str, account: str = "a_dev", key: Ed25519PrivateKey | None = None
) -> None:
    """Signs the computer whose data is in `data` in to the hub at `hub_url`. A computer signed
    in anywhere else is left as it is. With the hub's `key` the certificate is signed, so a relay
    that checks certificates against the hub (remote control) takes it."""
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
    body = claims.model_dump_json().encode()
    signature = b"unchecked" if key is None else key.sign(body)
    certificate = f"{b64encode(body)}.{b64encode(signature)}"
    store.save(
        Entitlement(
            accounts=hub_url,
            email=f"{account}@example.com",
            certificate=certificate,
            expires_at=claims.exp,
        )
    )


class _Page:
    """A browser page from one of `origins` counts as signed in as `account`, or as the account
    `accounts` names for its origin, so two people can try the apps side by side."""

    def __init__(
        self,
        app: Starlette,
        origins: tuple[str, ...],
        account: str,
        accounts: Mapping[str, str],
    ) -> None:
        self._app = app
        self._origins = origins
        self._account = account
        self._accounts = accounts

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        headers = dict(scope.get("headers", ()))
        origin = headers.get(b"origin", b"").decode()
        account = self._accounts.get(origin, self._account)
        if scope["type"] != "http" or origin not in self._origins:
            await self._app(scope, receive, send)
        elif scope["path"] == "/me":
            email = f"{account}@example.com"
            me: dict[str, Any] = {
                "id": account,
                "email": email,
                "name": email,
                "machines": [],
            }
            await JSONResponse(me)(scope, receive, send)
        elif scope["path"] == "/tickets":
            await (await self._ticket(Request(scope, receive), account))(scope, receive, send)
        else:
            if b"authorization" not in headers and ACCOUNT_HEADER not in headers:
                added = (ACCOUNT_HEADER, account.encode())
                scope = {**scope, "headers": [*scope["headers"], added]}
            await self._app(scope, receive, send)

    async def _ticket(self, request: Request, account: str) -> JSONResponse:
        raw = await request.body()
        asked: dict[str, Any] = json.loads(raw) if raw else {}
        now = self._app.state.hub.clock()
        claims = TicketClaims(
            aud=asked.get("aud", "daemon"),
            account=account,
            nonce=secrets.token_hex(8),
            iat=now,
            exp=now + timedelta(seconds=60),
        )
        body = claims.model_dump_json().encode()
        key = self._app.state.hub.key
        return JSONResponse({"ticket": f"{b64encode(body)}.{b64encode(key.sign(body))}"})


def for_browser(
    app: Starlette,
    origins: tuple[str, ...],
    account: str,
    accounts: Mapping[str, str] | None = None,
) -> ASGIApp:
    return CORSMiddleware(
        _Page(app, origins, account, accounts or {}),
        allow_origins=origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["authorization", "content-type", "idempotency-key"],
    )
