"""The organization's other rooms, for the agent's ask_session tool (ADR 0032): the hub lists the
rooms shown in the channels of this room's organization, and an ask joins one with a room pass
(ADR 0025), sends it, and waits for that room's agent to answer.

Only a room shown in a channel has an organization to ask. The host asks the hub as the signed-in
account, so the agent finds only the rooms its owner could open."""

import asyncio
import json
import secrets
import time
from collections.abc import Callable
from contextlib import suppress
from dataclasses import replace
from typing import Final, Protocol

import structlog
from pydantic import ValidationError

from plural.agent.tools.extra.sessions import NoAnswer, OrgSession
from plural.client.connection import CommandRejected
from plural.client.reconnect import JoinLink, SessionClient
from plural.host.hub import HubRefused, HubUnreachable
from plural.protocol.commands import ClientInfo, HubProof, PeerAsk
from plural.protocol.events import PeerAnswered, PeerResolved, ToolStarted
from plural.protocol.hub import (
    ChannelPage,
    InboxAction,
    InboxItem,
    InboxItemCreate,
    InboxKind,
    InboxPage,
    InboxVerb,
    OrganizationPage,
    OrgMemberPage,
    RoomEntry,
    RoomPass,
    RoomStatus,
    SharedRoomPage,
)
from plural.security.channel import ChannelError

log = structlog.get_logger(__name__)

REFRESH_S: Final = 30.0
ANSWER_WAIT_S: Final = 30 * 60
# A person answers an inbox ask when they get to it: asked again after a growing wait, up to this.
INBOX_FIRST_POLL_S: Final = 3.0
INBOX_MAX_POLL_S: Final = 30.0
INBOX_WAIT_S: Final = 4 * 3600
CLIENT: Final = ClientInfo(kind="session", version="1")
# What can be asked: a room someone runs now and this account may come into.
ASKABLE: Final = {RoomStatus.IDLE, RoomStatus.RUNNING, RoomStatus.WAITING}
ENTERED: Final = {RoomEntry.OWNER, RoomEntry.ALLOWED}


class Hub(Protocol):
    async def forward(
        self,
        method: str,
        path: str,
        data: bytes = b"",
        *,
        query: str = "",
        idempotency_key: str | None = None,
    ) -> bytes: ...

    async def room_pass(self, channel: str, room: str) -> RoomPass: ...

    def join_proof(self, room_pass: str, url: str, room: str) -> HubProof: ...


class _Page[T](Protocol):
    @property
    def items(self) -> tuple[T, ...]: ...

    @property
    def next_cursor(self) -> str | None: ...


class OrgSessions:
    def __init__(
        self,
        client: Hub,
        *,
        room: str,
        repo: Callable[[], str | None],
        channel: Callable[[], str | None] = lambda: None,
    ) -> None:
        self._client = client
        self._room = room
        self._repo = repo
        self._channel = channel
        # Room id → the channel it is shown in, and how the agent names it.
        self._rooms: dict[str, tuple[str, OrgSession, str | None]] = {}
        self._at = float("-inf")
        self._refreshing: asyncio.Task[object] | None = None
        # Whether the hub has an inbox: learnt once, by the first ask.
        self._inbox: bool | None = None

    def follow(self, channel: Callable[[], str | None]) -> None:
        """Where the room is shown, once the host knows; None when the hub stops showing it."""
        self._channel = channel

    def known(self) -> tuple[OrgSession, ...]:
        # The list is read when the tool is described; a stale one refreshes in the background.
        if time.monotonic() - self._at > REFRESH_S and (
            self._refreshing is None or self._refreshing.done()
        ):
            with suppress(RuntimeError):
                self._refreshing = asyncio.get_running_loop().create_task(self.refresh())
        return self.known_now()

    def known_now(self) -> tuple[OrgSession, ...]:
        return tuple(session for _, session, _ in self._rooms.values())

    async def refresh(self) -> tuple[OrgSession, ...]:
        channel = self._channel()
        if not channel:
            self._rooms = {}
            return ()
        try:
            self._rooms = await self._listed(channel)
            self._at = time.monotonic()
        except (HubUnreachable, HubRefused, ValidationError) as error:
            log.warning("org_sessions.refresh_failed", error=str(error))
        return self.known_now()

    async def _listed(self, channel: str) -> dict[str, tuple[str, OrgSession, str | None]]:
        # shortcut: the hub has no "channel → organization" read, so every organization's
        # channels are read until this one is found; add that read when organizations grow many.
        for view in await self._all("/v1/orgs", OrganizationPage.model_validate_json):
            organization = view.organization.id
            path = f"/v1/orgs/{organization}/channels"
            channels = await self._all(path, ChannelPage.model_validate_json)
            if any(item.id == channel for item in channels):
                break
        else:
            return {}
        members = await self._all(
            f"/v1/orgs/{organization}/members", OrgMemberPage.model_validate_json
        )
        names = {member.account_id: member.name for member in members}
        found: dict[str, tuple[str, OrgSession, str | None]] = {}
        for item in channels:
            if item.archived_at is not None:
                continue
            path = f"/v1/channels/{item.id}/rooms"
            for room in await self._all(path, SharedRoomPage.model_validate_json):
                if (
                    room.id == self._room
                    or room.url is None
                    or room.status not in ASKABLE
                    or room.entry not in ENTERED
                ):
                    continue
                session = OrgSession(
                    room=room.id,
                    owner=names.get(room.owner_account_id, "someone"),
                    repo=room.repo or room.title or room.id,
                    title=room.title,
                    agent=None,
                    status=room.status.value,
                    # One's own session is asked directly: the inbox has nobody else to ask.
                    owner_account=""
                    if room.owner_account_id == view.me.account_id
                    else room.owner_account_id,
                    organization=organization,
                )
                found[room.id] = (item.id, session, room.host_key)
        return found

    async def _all[T](self, path: str, read: Callable[[bytes], _Page[T]]) -> list[T]:
        items: list[T] = []
        cursor: str | None = None
        while True:
            query = f"cursor={cursor}" if cursor else ""
            page = read(await self._client.forward("GET", path, query=query))
            items += page.items
            cursor = page.next_cursor
            if not cursor:
                return items

    async def ask(
        self, session: OrgSession, text: str, emit: Callable[[str], None], cancel: asyncio.Event
    ) -> str:
        shown = self._rooms.get(session.room)
        if shown is None:
            raise NoAnswer(f"{session.label} is not running any more")
        if self._inbox is not False and session.owner_account and session.organization:
            answer = await self._ask_through_inbox(session, text, emit, cancel)
            if answer is not None:
                return answer
        try:
            given = await self._client.room_pass(shown[0], session.room)
        except HubRefused as refused:
            raise NoAnswer(f"{session.label} cannot be joined: {refused}") from None
        except HubUnreachable:
            raise NoAnswer("the hub did not answer, so the session could not be joined") from None

        def prove(room: str, url: str) -> HubProof:
            return self._client.join_proof(given.room_pass, url, room)

        link = replace(JoinLink.parse(given.url), key=shown[2])
        client = SessionClient(link, name="session", client=CLIENT, hub=prove)
        return await converse(client, session, text, self._repo(), emit, cancel)

    async def _ask_through_inbox(
        self, session: OrgSession, text: str, emit: Callable[[str], None], cancel: asyncio.Event
    ) -> str | None:
        """Puts the ask in the owner's inbox and waits for what they answer (ADR 0026): nothing
        runs on their side until they say so. None when the hub has no inbox, and the ask goes to
        the room itself as before."""
        room = self._room if self._room.startswith("r_") else None
        made = InboxItemCreate(
            organization_id=session.organization,
            to_account=session.owner_account,
            to_room=session.room,
            from_room=room,
            kind=InboxKind.ASK,
            text=text,
        )
        try:
            reply = await self._client.forward(
                "POST",
                "/v1/inbox/items",
                made.model_dump_json(exclude_unset=True).encode(),
                idempotency_key=secrets.token_urlsafe(16),
            )
        except HubRefused as refused:
            if refused.status in (404, 405) and refused.code != "not_found":
                self._inbox = False
                return None
            raise NoAnswer(f"the hub did not take the ask: {refused}") from None
        except HubUnreachable:
            raise NoAnswer("the hub did not answer, so the ask was not sent") from None
        self._inbox = True
        asked = InboxItem.model_validate_json(reply)
        emit(f"in {session.owner}'s inbox; waiting for them to answer\n")
        try:
            return await self._wait_for_reply(asked, session, cancel)
        except asyncio.CancelledError:
            await self._withdraw(asked)
            raise

    async def _wait_for_reply(
        self, asked: InboxItem, session: OrgSession, cancel: asyncio.Event
    ) -> str:
        loop = asyncio.get_running_loop()
        end = loop.time() + INBOX_WAIT_S
        pause = INBOX_FIRST_POLL_S
        while True:
            if cancel.is_set():
                await self._withdraw(asked)
                raise NoAnswer("the run was stopped")
            for item in await self._mine():
                if item.reply_to == asked.id:
                    return item.text
            if loop.time() + pause > end:
                raise NoAnswer(
                    f"{session.owner} has not answered yet. The ask stays in their inbox, and "
                    "their answer will come to yours; do not wait for it in this run"
                )
            with suppress(TimeoutError):
                await asyncio.wait_for(cancel.wait(), pause)
            pause = min(pause * 2, INBOX_MAX_POLL_S)

    async def _mine(self) -> list[InboxItem]:
        # shortcut: reads the whole inbox each time, since the hub cannot ask for the reply to one
        # item; add that filter on the hub when inboxes grow long.
        items: list[InboxItem] = []
        cursor: str | None = None
        while True:
            query = f"cursor={cursor}" if cursor else ""
            try:
                reply = await self._client.forward("GET", "/v1/inbox", query=query)
            except (HubUnreachable, HubRefused) as error:
                log.warning("org_sessions.inbox_read_failed", error=str(error))
                return items
            page = InboxPage.model_validate(json.loads(reply))
            items += page.items
            cursor = page.next_cursor
            if not cursor:
                return items

    async def _withdraw(self, asked: InboxItem) -> None:
        action = InboxAction(verb=InboxVerb.WITHDRAW)
        # Already answered, or the hub is away: the ask then stays where it is.
        with suppress(HubUnreachable, HubRefused):
            await self._client.forward(
                "POST",
                f"/v1/inbox/items/{asked.id}/actions",
                action.model_dump_json(exclude_unset=True).encode(),
                idempotency_key=secrets.token_urlsafe(16),
            )


async def converse(
    client: SessionClient,
    session: OrgSession,
    text: str,
    repo: str | None,
    emit: Callable[[str], None],
    cancel: asyncio.Event,
) -> str:
    """Joins with `client`, asks, and waits for the other session's answer, the host's no, the
    run being stopped, or half an hour."""
    waiting = asyncio.ensure_future(_answer(client, session, text, repo, emit))
    stopped = asyncio.ensure_future(cancel.wait())
    try:
        done, _ = await asyncio.wait(
            {waiting, stopped}, timeout=ANSWER_WAIT_S, return_when=asyncio.FIRST_COMPLETED
        )
        if waiting in done:
            return waiting.result()
        raise NoAnswer(
            "the run was stopped"
            if cancel.is_set()
            else f"{session.label} did not answer in 30 minutes"
        )
    finally:
        stopped.cancel()
        # Cancelling the conversation ends its connection.
        waiting.cancel()


async def _answer(
    client: SessionClient,
    session: OrgSession,
    text: str,
    repo: str | None,
    emit: Callable[[str], None],
) -> str:
    asked = False
    try:
        async for event in client.events():
            me = client.projection.me_id
            if not asked and me is not None:
                asked = True
                await client.send(PeerAsk(text=text, from_repo=repo))
                emit("waiting for them to let it in\n")
            match event:
                case PeerResolved(participant_id=who, granted=granted) if who == me:
                    if not granted:
                        raise NoAnswer(f"{session.owner} did not let the ask in")
                    emit(f"{session.owner} let it in\n")
                case ToolStarted(call=call) if asked:
                    emit(f"· {call.name} {call.subject}\n")
                case PeerAnswered(to=to, text=answer, error=error) if to == me:
                    if error or not answer:
                        raise NoAnswer(f"{session.label} could not answer: {error or 'no answer'}")
                    return answer
                case _:
                    pass
    except CommandRejected as rejected:
        raise NoAnswer(f"{session.label} refused the ask: {rejected.error.message}") from None
    except ChannelError as error:
        raise NoAnswer(f"{session.label} could not be asked safely: {error}") from None
    raise NoAnswer(f"the connection to {session.label} closed before it answered")
