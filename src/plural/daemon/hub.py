"""The desktop app's way to the hub: its page has no account session of its own, so the daemon
signs the page's request as this computer and hands the hub's answer back.

Only what a person does in the app is listed. Sharing a room and asking who may stay in it are the
host's own calls, and a web page asks the hub itself (ADR 0023, ADR 0025).
"""

import json
import re
from urllib.parse import urlencode

from starlette.requests import Request
from starlette.responses import Response

from plural.daemon.operations import Problem
from plural.host.account import AccountStore
from plural.host.hub import HubClient, HubRefused, HubUnreachable

# The ids and invite codes of the hub. Nothing here can leave the path it stands in.
_ID = r"[A-Za-z0-9_-]{1,128}"
ROUTES: tuple[tuple[str, str], ...] = (
    ("GET", "orgs"),
    ("POST", "orgs"),
    ("PATCH", "orgs/{id}"),
    ("GET", "orgs/{id}/members"),
    ("PATCH", "orgs/{id}/members/{id}"),
    ("DELETE", "orgs/{id}/members/{id}"),
    ("GET", "orgs/{id}/channels"),
    ("POST", "orgs/{id}/channels"),
    ("PATCH", "orgs/{id}/channels/{id}"),
    ("DELETE", "orgs/{id}/channels/{id}"),
    ("GET", "orgs/{id}/invites"),
    ("POST", "orgs/{id}/invites"),
    ("DELETE", "orgs/{id}/invites/{id}"),
    ("POST", "invites/{id}/accept"),
    ("GET", "inbox"),
    ("POST", "inbox/items"),
    ("POST", "inbox/items/{id}/actions"),
    ("GET", "channels/{id}/rooms"),
    ("PATCH", "channels/{id}/rooms/{id}"),
    ("DELETE", "channels/{id}/rooms/{id}"),
    ("POST", "channels/{id}/rooms/{id}/pass"),
)
_ALLOWED = tuple((method, re.compile(path.replace("{id}", _ID))) for method, path in ROUTES)
METHODS = sorted({method for method, _ in ROUTES})


def _body(raw: bytes) -> bytes:
    """The body as it will be signed. The hub checks what is in it."""
    if not raw:
        return raw
    try:
        if isinstance(json.loads(raw), dict):
            return raw
    except ValueError:
        pass
    raise Problem(400, "bad_request", "the request body is not valid")


async def forward(accounts: AccountStore, request: Request) -> Response:
    path = str(request.path_params["path"])
    if not any(
        method == request.method and pattern.fullmatch(path) for method, pattern in _ALLOWED
    ):
        raise Problem(400, "bad_request", "that is not something the app asks of the hub")
    cursor = request.query_params.get("cursor")
    try:
        reply = await HubClient(accounts).forward(
            request.method,
            f"/v1/{path}",
            _body(await request.body()),
            query="" if cursor is None else urlencode({"cursor": cursor}),
            idempotency_key=request.headers.get("idempotency-key"),
        )
        if not reply:
            return Response(status_code=204)
        json.loads(reply)  # a captive portal's page is not the hub's answer
    except HubRefused as error:
        raise Problem(error.status, error.code, str(error)) from error
    except (HubUnreachable, ValueError) as error:
        raise Problem(502, "hub_unreachable", "the hub did not answer") from error
    return Response(reply, media_type="application/json")
