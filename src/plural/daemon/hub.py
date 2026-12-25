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
    ("DELETE", "orgs/{id}"),
    # The plan: the hub answers with a page of the payment provider to open (ADR 0042).
    ("GET", "orgs/{id}/billing"),
    ("POST", "orgs/{id}/billing/checkout"),
    ("POST", "orgs/{id}/billing/portal"),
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
    ("GET", "invites/{id}"),
    ("POST", "invites/{id}/accept"),
    ("GET", "inbox"),
    ("GET", "inbox/sent"),
    ("POST", "inbox/items"),
    ("POST", "inbox/items/{id}/actions"),
    ("GET", "channels/{id}/rooms"),
    ("PATCH", "channels/{id}/rooms/{id}"),
    ("DELETE", "channels/{id}/rooms/{id}"),
    ("POST", "channels/{id}/rooms/{id}/pass"),
    # Private rooms: asking in, and the owner's answer (plan stage 2).
    ("POST", "channels/{id}/rooms/{id}/requests"),
    ("GET", "channels/{id}/rooms/{id}/requests"),
    ("PUT", "channels/{id}/rooms/{id}/people/{id}"),
    ("DELETE", "channels/{id}/rooms/{id}/people/{id}"),
    ("GET", "orgs/{id}/room-requests"),
    # Profiles, presence, chat and topics (ADR 0026).
    ("GET", "me/profile"),
    ("PATCH", "me/profile"),
    ("PUT", "me/presence"),
    ("GET", "orgs/{id}/profiles"),
    ("PATCH", "orgs/{id}/me/profile"),
    ("POST", "channels/{id}/attachments"),
    ("GET", "attachments/{id}"),
    ("GET", "orgs/{id}/events"),
    ("GET", "channels/{id}/messages"),
    ("POST", "channels/{id}/messages"),
    ("POST", "channels/{id}/typing"),
    ("GET", "channels/{id}/topics"),
    ("POST", "channels/{id}/topics"),
    ("PATCH", "topics/{id}"),
    ("DELETE", "topics/{id}"),
    ("GET", "topics/{id}/messages"),
    ("POST", "topics/{id}/messages"),
    ("PATCH", "messages/{id}"),
    ("DELETE", "messages/{id}"),
    ("POST", "messages/{id}/reactions"),
    # Tasks of a channel (ADR 0057). One that needs a session is taken at `/v1/tasks/{id}/take`.
    ("GET", "channels/{id}/tasks"),
    ("POST", "channels/{id}/tasks"),
    ("GET", "tasks/inbox"),
    ("GET", "tasks/{id}"),
    ("PATCH", "tasks/{id}"),
    ("PATCH", "tasks/{id}/links"),
    ("POST", "tasks/{id}/actions"),
    ("GET", "tasks/{id}/story"),
    ("PUT", "tasks/{id}/story"),
    ("POST", "tasks/{id}/files"),
    ("DELETE", "tasks/{id}/files/{id}"),
    # The files of a channel (ADR 0062).
    ("GET", "channels/{id}/files"),
    ("POST", "channels/{id}/files"),
    ("GET", "files/{id}"),
    ("DELETE", "files/{id}"),
    ("POST", "files/{id}/versions"),
    ("POST", "files/{id}/notes"),
    ("PATCH", "files/{id}/notes/{id}"),
    ("DELETE", "files/{id}/notes/{id}"),
    # Which events suggest tasks (ADR 0061). The app sets one at `/v1/channels/{id}/watches`, where
    # GitHub is told of it too.
    ("GET", "channels/{id}/watches"),
    ("PUT", "channels/{id}/watches"),
    ("DELETE", "watches/{id}"),
    # Direct messages (plan stage 2): their chat uses the channel routes with their id.
    ("GET", "orgs/{id}/conversations"),
    ("POST", "orgs/{id}/conversations"),
    # Connectors (ADR 0030). A room's tools and calls go from its host to the hub, not through here.
    ("GET", "orgs/{id}/connectors"),
    ("POST", "orgs/{id}/connectors"),
    ("DELETE", "connectors/{id}"),
    ("PATCH", "connectors/{id}"),
    ("GET", "channels/{id}/connectors"),
    ("PUT", "channels/{id}/connectors/{id}"),
    ("DELETE", "channels/{id}/connectors/{id}"),
    ("GET", "orgs/{id}/connector-calls"),
    ("GET", "orgs/{id}/connector-consents"),
    ("PUT", "connector-consents/{id}"),
    ("DELETE", "connector-consents/{id}"),
    # Plural in the chat (ADR 0033).
    ("GET", "orgs/{id}/assistant"),
    ("PATCH", "orgs/{id}/assistant"),
    # Skills on the hub (ADR 0031).
    ("GET", "orgs/{id}/skills"),
    ("POST", "orgs/{id}/skills"),
    ("GET", "channels/{id}/skills"),
    ("POST", "channels/{id}/skills"),
    ("GET", "channels/{id}/rooms/{id}/skills"),
    ("POST", "channels/{id}/rooms/{id}/skills"),
    ("PUT", "channels/{id}/rooms/{id}/skills-off/{id}"),
    ("DELETE", "channels/{id}/rooms/{id}/skills-off/{id}"),
    ("PATCH", "skills/{id}"),
    ("DELETE", "skills/{id}"),
    # Context of the organization and its channels (ADR 0027).
    ("GET", "orgs/{id}/context"),
    ("POST", "orgs/{id}/context"),
    ("GET", "orgs/{id}/context/search"),
    ("GET", "channels/{id}/context"),
    ("POST", "channels/{id}/context"),
    ("PATCH", "context/{id}"),
    ("DELETE", "context/{id}"),
    ("GET", "context/{id}/history"),
)
# The query a request may carry: a page cursor, where the event stream continues and how long to
# wait for it, which context entries to list. Each is a number, a hub cursor or a word from a fixed
# list; the one exception is `q`, the words a context search looks for.
QUERY = {
    "cursor": re.compile(r"[A-Za-z0-9_.:-]{1,512}"),
    "after": re.compile(r"[0-9]{1,12}"),
    "wait": re.compile(r"[0-9]{1,2}"),
    "before": re.compile(r"[A-Za-z0-9_.:-]{1,512}"),
    "status": re.compile(r"active|proposed|archived"),
    "channel": re.compile(r"[a-z]+_[A-Za-z0-9]{1,60}"),
    "list": re.compile(r"now|later|done|archived"),
    "mine": re.compile(r"1"),
    "latest": re.compile(r"1"),
    "made_by": re.compile(r"person|agent"),
    "repo": re.compile(r"[a-z0-9._~:/-]{1,300}"),
    "limit": re.compile(r"[0-9]{1,3}"),
    "q": re.compile(r"[^\x00-\x1f\x7f]{1,400}"),
}
# The hub holds the event stream open for up to 30 seconds; its forward waits a little longer.
EVENTS_TIMEOUT_S = 40.0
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
    query: dict[str, str] = {}
    for key, value in request.query_params.items():
        pattern = QUERY.get(key)
        if pattern is None or not pattern.fullmatch(value):
            raise Problem(400, "bad_request", "that query is not something the app asks of the hub")
        query[key] = value
    streaming = path.endswith("/events")
    try:
        reply = await HubClient(accounts).forward(
            request.method,
            f"/v1/{path}",
            _body(await request.body()),
            query=urlencode(query),
            idempotency_key=request.headers.get("idempotency-key"),
            **({"timeout": EVENTS_TIMEOUT_S} if streaming else {}),
        )
        if not reply:
            return Response(status_code=204)
        json.loads(reply)  # a captive portal's page is not the hub's answer
    except HubRefused as error:
        raise Problem(error.status, error.code, str(error)) from error
    except (HubUnreachable, ValueError) as error:
        raise Problem(502, "hub_unreachable", "the hub did not answer") from error
    return Response(reply, media_type="application/json")
