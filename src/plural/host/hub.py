"""Shows a shared room on the hub (ADR 0023, ADR 0024).

A room is shared only when someone names a channel for it. A private room makes no hub request
at all. The host remembers the channel in the session, and a resumed session only reports what is
already there: `PATCH` never creates a record, so a room made private elsewhere stays private.

The record carries the room's address when others can reach it through a relay the hub knows
(ADR 0025); a loopback or LAN address never leaves the computer.
"""

import asyncio
import ipaddress
import re
import secrets
import sqlite3
import time
from collections.abc import Callable
from contextlib import closing
from datetime import timedelta
from http.client import HTTPException
from typing import Protocol
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request

import structlog
from pydantic import BaseModel, TypeAdapter, ValidationError

from plural.host.account import AccountError, AccountStore
from plural.host.config import HostSettings
from plural.host.relay_http import urlopen
from plural.host.repo import RepoFacts, repo_facts
from plural.protocol.commands import HubProof
from plural.protocol.hub import (
    HubProblem,
    RoomPass,
    RoomPassClaims,
    RoomPassRequest,
    RoomStatus,
    RoomUrl,
    SharedRoomPublish,
    SharedRoomUpdate,
)
from plural.protocol.models import EntryKind, SessionState
from plural.protocol.relay import USER_AGENT
from plural.security.identity import authorization, build_hub_proof
from plural.security.service_time import ahead, service_now
from plural.security.tokens import b64decode
from plural.storage.sessions import (
    HUB_ACCOUNT,
    HUB_CHANNEL,
    UNTITLED,
    read_session,
    session_path,
)

log = structlog.get_logger(__name__)

REQUEST_TIMEOUT_S = 8.0
# Shorter than the daemon waits for a stopping host before it kills it.
OFFLINE_TIMEOUT_S = 3.0
POLL_S = 2.0
HEARTBEAT_S = 30.0
REPO_REFRESH_S = 30.0
RETRY_MAX_S = 60.0
# Refusals of an update that waiting cannot fix. Anything else, a full plan or an expired
# sign-in among them, is tried again.
GONE = frozenset({"not_found", "forbidden", "wrong_machine", "room_archived", "channel_archived"})
# What says a room is off the hub already. A refusal (`forbidden`, `wrong_machine`) is not.
UNLISTED = frozenset({"not_found", "room_archived", "channel_archived"})
# A hub id, as a session remembers its channel: anything else never goes into a path.
HUB_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
# The hub takes a request signed within a minute of its own time. A refusal that shows this
# computer was further off than this may be about the time, and the request is signed again.
CLOCK_OFF = timedelta(seconds=30)

Card = dict[str, str | int | None]
Send = Callable[..., tuple[int, bytes]]


class HubUnreachable(Exception):
    pass


class HubRefused(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


class Memory(Protocol):
    async def meta(self, key: str) -> str | None: ...
    async def set_meta(self, key: str, value: str) -> None: ...


class RoomHub(Protocol):
    @property
    def machine(self) -> str: ...
    @property
    def account(self) -> str | None:
        """Who is signed in: the account's id and address."""
        ...

    async def request(self, method: str, path: str, body: BaseModel) -> bytes:
        """The hub's answer. Raises `HubUnreachable` or `HubRefused`."""
        ...


def public_address(url: str) -> str | None:
    """The room's address if it may be published: not this computer's, not one of its network's."""
    try:
        TypeAdapter(RoomUrl).validate_python(url)
        host = urlsplit(url).hostname or ""
    except ValueError:
        return None
    try:
        return url if ipaddress.ip_address(host).is_global else None
    except ValueError:
        local = "." not in host or host.endswith((".localhost", ".local", ".internal", ".lan"))
        return None if local else url


def _send(
    method: str, url: str, body: bytes, headers: dict[str, str], timeout: float = REQUEST_TIMEOUT_S
) -> tuple[int, bytes]:
    request = Request(url, data=body, method=method, headers=headers)
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.status, response.read()
    except HTTPError as error:
        return error.code, error.read()
    except (OSError, HTTPException) as error:
        raise HubUnreachable(f"the hub did not answer: {error}") from error


class HubClient:
    """Requests signed with this computer's account certificate. The hub is part of the accounts
    service, so its address is the one this computer is signed in to."""

    def __init__(self, account: AccountStore, send: Send = _send) -> None:
        self._account = account
        self._send = send

    @property
    def machine(self) -> str:
        return self._account.identity().member_id

    @property
    def account(self) -> str | None:
        try:
            held = self._account.load()
        except AccountError:
            return None
        return None if held is None else f"{held.account} {held.email}"

    def shared_by(self, room: str) -> str | None:
        """The account that showed a session kept on this computer in its channel."""
        path = session_path(self._account.path.parent, room)
        with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as db:
            row = db.execute("SELECT value FROM meta WHERE key = ?", (HUB_ACCOUNT,)).fetchone()
        return row[0] if row else None

    async def request(self, method: str, path: str, body: BaseModel) -> bytes:
        return await self.forward(method, path, body.model_dump_json(exclude_unset=True).encode())

    async def room_pass(self, channel: str, room: str) -> RoomPass:
        """A short pass into a colleague's room for this computer's key (ADR 0025)."""
        asked = RoomPassRequest(key=self._account.identity().public_b64)
        reply = await self.request("POST", f"/v1/channels/{channel}/rooms/{room}/pass", asked)
        try:
            return RoomPass.model_validate_json(reply)
        except ValidationError:
            raise HubRefused(
                502, "failed", "the hub sent a pass this computer cannot read"
            ) from None

    def join_proof(self, room_pass: str, url: str, room: str) -> HubProof:
        """`session.hello.hub` with a pass from `room_pass`, signed by the key it was asked for
        and for the moment the hub gave it: the host checks that by the hub's clock."""
        claims = RoomPassClaims.model_validate_json(b64decode(room_pass.split(".")[0]))
        return build_hub_proof(
            self._account.identity(),
            room_pass,
            url,
            room,
            timestamp=int(claims.iat.timestamp()),
            nonce=secrets.token_hex(8),
        )

    async def forward(
        self,
        method: str,
        path: str,
        data: bytes = b"",
        *,
        query: str = "",
        idempotency_key: str | None = None,
        timeout: float | None = None,
    ) -> bytes:
        """`request` with a body already written. The hub's proof covers the path, not the query."""
        certificate = await self._account.certificate()
        try:
            held = self._account.load()
        except AccountError as error:
            raise HubRefused(401, "signed_out", str(error)) from error
        if certificate is None or held is None:
            raise HubRefused(401, "signed_out", "sign this computer in with plural login")
        url = f"{held.accounts}{path}?{query}" if query else f"{held.accounts}{path}"
        extra = () if timeout is None else (timeout,)

        async def ask() -> tuple[int, bytes]:
            proof = authorization(
                self._account.identity(),
                certificate,
                method,
                path,
                data,
                timestamp=int(service_now(url).timestamp()),
                nonce=secrets.token_hex(8),
            )
            headers = {
                "authorization": proof,
                "content-type": "application/json",
                "user-agent": USER_AGENT,
            }
            if idempotency_key is not None:
                headers["idempotency-key"] = idempotency_key
            return await asyncio.to_thread(self._send, method, url, data, headers, *extra)

        known = ahead(url)
        status, reply = await ask()
        if status == 401 and abs(ahead(url) - known) > CLOCK_OFF:
            status, reply = await ask()  # the refusal told the hub's time
        if status < 300:
            return reply
        try:
            problem = HubProblem.model_validate_json(reply).error
        except ValidationError:
            raise HubRefused(status, "failed", f"the hub answered {status}") from None
        raise HubRefused(status, problem.code, problem.message)


ACTIVITY_CHARS = 160


def _line(text: str) -> str:
    """The first line worth showing, cut to fit a preview."""
    first = next((line.strip() for line in text.splitlines() if line.strip()), "")
    first = first.lstrip("#>*- ").strip()
    if len(first) > ACTIVITY_CHARS:
        first = first[: ACTIVITY_CHARS - 1].rstrip() + "…"
    return first


def status_of(state: SessionState) -> RoomStatus:
    if state.approvals or state.proposals or state.join_requests or state.access_requests:
        return RoomStatus.WAITING
    return RoomStatus.RUNNING if state.run is not None else RoomStatus.IDLE


def activity_of(state: SessionState) -> str | None:
    """What a colleague sees of the room before opening it: what waits for a person, what the
    agent is running, or the last thing said."""
    if state.approvals:
        call = next(iter(state.approvals.values())).call
        return _line(f"Waits for approval: {call.name} {call.subject}".strip())
    if state.questions:
        return "Waits for an answer"
    for entry in reversed(state.transcript):
        if entry.kind is EntryKind.TOOL and entry.tool is not None:
            if state.run is None:
                continue
            return _line(f"Running {entry.tool.name} {entry.tool.subject}".strip())
        if entry.kind in (EntryKind.ASSISTANT, EntryKind.PROMPT) and entry.text.strip():
            return _line(entry.text) or None
    return None


def _another(shared_by: str | None, now: str | None) -> str | None:
    """The address of who showed a room, when somebody else is signed in now: to them the hub
    says of a room it still shows that there is none."""
    if not shared_by or not now or set(shared_by.split(" ", 1)) & set(now.split(" ", 1)):
        return None
    return shared_by.split(" ", 1)[1]


async def unlist_room(client: HubClient, channel: str, room: str) -> None:
    """Takes a session being deleted off the hub, so its channel stops showing it.
    A room the hub no longer shows is already off. Raises `HubUnreachable` or `HubRefused`."""
    if HUB_ID.fullmatch(channel) is None:
        return
    try:
        await client.forward("DELETE", f"/v1/channels/{channel}/rooms/{room}")
    except HubRefused as error:
        sharer = _another(await asyncio.to_thread(client.shared_by, room), client.account)
        if sharer is not None:
            raise HubRefused(
                403, "other_account", f"it was shared as {sharer}, sign in as them first"
            ) from error
        if error.code not in UNLISTED:
            raise


class HubPresence:
    def __init__(
        self,
        client: RoomHub,
        settings: HostSettings,
        room: str,
        memory: Memory,
        state: Callable[[], SessionState],
        channel: str,
        *,
        host_key: str | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client = client
        # What a colleague's client expects this host to prove (ADR 0037).
        self._host_key = host_key
        self._settings = settings
        self._memory = memory
        self._state = state
        self._channel = channel
        self._path = f"/v1/channels/{channel}/rooms/{room}"
        self._room = room
        self._title = settings.title
        self._clock = clock
        # Only a channel named now shares the room; one remembered is only reported to.
        self._share = settings.channel is not None
        self._repo = RepoFacts(name=settings.workspace.name or "project", branch=None)
        self._repo_at = float("-inf")
        self._sent: Card | None = None
        self._sent_at = float("-inf")
        self.stopped = False
        self._gone = False
        # A local host's address is its own computer's; only the relay's is sent.
        self._url = public_address(settings.room_url(room)) if settings.relay_url else None

    @property
    def channel(self) -> str | None:
        """The channel the room is shown in; None once the hub no longer shows it."""
        return None if self._gone else self._channel

    def named(self, name: str) -> None:
        """The session got a name of its own: the channel lists it so from the next step on."""
        if not self._settings.title:
            self._title = name

    async def step(self) -> str | None:
        """Brings the hub up to date. Returns what the person should know when it could not."""
        if self.stopped:
            return None
        card = await self._card()
        due = self._clock() - self._sent_at >= HEARTBEAT_S
        if not self._share and card == self._sent and not due:
            return None
        try:
            if self._share:
                publication = SharedRoomPublish.model_validate(
                    {
                        **{key: value for key, value in card.items() if value is not None},
                        "host_machine": self._client.machine,
                        # Said with the first publication, so a restricted room is never open.
                        "visibility": self._settings.audience,
                    }
                )
                await self._client.request("PUT", self._path, publication)
                await self._memory.set_meta(HUB_CHANNEL, self._channel)
                await self._remember_account()
                self._share = False
            else:
                update = SharedRoomUpdate.model_validate(card)
                await self._client.request("PATCH", self._path, update)
                if self._sent is None:  # shared by a version that did not remember it
                    await self._remember_account()
        except HubUnreachable as error:
            log.warning("hub.unreachable", reason=str(error))
            if self._share:
                return f"This room is not shared yet, trying again: {error}"
            return f"The hub's record of this room is out of date: {error}"
        except HubRefused as error:
            log.warning("hub.refused", code=error.code, reason=str(error))
            if error.code == "unknown_relay" and self._url is not None:
                # The room is still worth showing; only joining it from the hub is lost.
                self._url = None
                note = f"Colleagues see this room but cannot join it from the hub: {error}"
                return await self.step() or note
            if error.code == "invalid_body" and self._host_key is not None:
                # A hub from before the field refuses all of a body that has it. The room is
                # joined there as before, without the sealed channel.
                self._host_key = None
                return await self.step()
            return await self._refused(error)
        self._sent, self._sent_at = card, self._clock()
        return None

    async def _remember_account(self) -> None:
        await self._memory.set_meta(HUB_ACCOUNT, self._client.account or "")

    async def _refused(self, error: HubRefused) -> str:
        if self._share:
            # What was asked for now and refused is not retried later behind the person's back.
            self.stopped = 400 <= error.status < 500 and error.status != 429
            return f"This room was not shared: {error}"
        if error.code in GONE:
            sharer = _another(await self._memory.meta(HUB_ACCOUNT), self._client.account)
            if sharer is not None:
                return (
                    f"Your team sees an old state of this room: it was shared as {sharer}, "
                    "sign in as them to update it"
                )
            self.stopped = self._gone = True
            await self._memory.set_meta(HUB_CHANNEL, "")
            return f"This room is no longer shown on the hub: {error}"
        return f"The hub did not take the latest state of this room: {error}"

    async def run(self) -> None:
        delay = POLL_S
        while not self.stopped:
            await asyncio.sleep(delay)
            delay = POLL_S if await self.step() is None else min(RETRY_MAX_S, delay * 2)

    async def offline(self) -> None:
        """Said on the way out; a hub that cannot be told finds out when the heartbeats stop."""
        if self.stopped or self._share:
            return
        try:
            update = SharedRoomUpdate(status=RoomStatus.OFFLINE)
            async with asyncio.timeout(OFFLINE_TIMEOUT_S):
                await self._client.request("PATCH", self._path, update)
        except (HubUnreachable, HubRefused, TimeoutError) as error:
            log.warning("hub.offline_not_sent", reason=str(error))

    async def _card(self) -> Card:
        if self._clock() - self._repo_at >= REPO_REFRESH_S:
            self._repo = await repo_facts(self._settings.workspace)
            self._repo_at = self._clock()
        # `url` is always said, so an address the room no longer has is cleared.
        state = self._state()
        card: Card = {
            "status": status_of(state).value,
            "repo": self._repo.name[:200],
            "url": self._url,
            "activity": activity_of(state),
            "people": sum(1 for p in state.participants.values() if p.connected),
        }
        if self._host_key is not None:
            card["host_key"] = self._host_key
        # Named as this computer's session list names it, once it has a name: a resumed session
        # nobody has prompted yet keeps the title the hub has.
        if not self._title:
            path = session_path(self._settings.state_dir, self._room)
            info = await asyncio.to_thread(read_session, path)
            self._title = info.title if info is not None and info.title != UNTITLED else None
        if self._title:
            card["title"] = self._title
        return card


async def open_hub_presence(
    settings: HostSettings,
    room: str,
    memory: Memory,
    state: Callable[[], SessionState],
    *,
    client: RoomHub | None = None,
    host_key: str | None = None,
) -> HubPresence | None:
    """None for a private room: one with no channel named now and none remembered."""
    channel = settings.channel or await memory.meta(HUB_CHANNEL)
    if not channel:
        return None
    client = client or HubClient(AccountStore(settings.state_dir))
    return HubPresence(client, settings, room, memory, state, channel, host_key=host_key)
