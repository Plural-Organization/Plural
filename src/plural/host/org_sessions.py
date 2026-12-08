"""The organization's other rooms, for the agent's ask_session tool (ADR 0032): the hub lists the
rooms shown in the channels of this room's organization, and an ask joins one with a room pass
(ADR 0025), sends it, and waits for that room's agent to answer.

Only a room shown in a channel has an organization to ask. The host asks the hub as the signed-in
account, so the agent finds only the rooms its owner could open."""

import asyncio
import time
from collections.abc import Callable
from contextlib import suppress
from typing import Final, Protocol

import structlog
from pydantic import ValidationError

from plural.agent.tools.extra.sessions import NoAnswer, TeamSession
from plural.client.connection import CommandRejected
from plural.client.reconnect import JoinLink, SessionClient
from plural.host.hub import HubRefused, HubUnreachable
from plural.protocol.commands import ClientInfo, HubProof, PeerAsk
from plural.protocol.events import PeerAnswered, PeerResolved, ToolStarted
from plural.protocol.hub import (
    ChannelPage,
    OrganizationPage,
    OrgMemberPage,
    RoomEntry,
    RoomPass,
    RoomStatus,
    SharedRoomPage,
)

log = structlog.get_logger(__name__)

REFRESH_S: Final = 30.0
ANSWER_WAIT_S: Final = 30 * 60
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
        self._rooms: dict[str, tuple[str, TeamSession]] = {}
        self._at = float("-inf")
        self._refreshing: asyncio.Task[object] | None = None

    def follow(self, channel: Callable[[], str | None]) -> None:
        """Where the room is shown, once the host knows; None when the hub stops showing it."""
        self._channel = channel

    def known(self) -> tuple[TeamSession, ...]:
        # The list is read when the tool is described; a stale one refreshes in the background.
        if time.monotonic() - self._at > REFRESH_S and (
            self._refreshing is None or self._refreshing.done()
        ):
            with suppress(RuntimeError):
                self._refreshing = asyncio.get_running_loop().create_task(self.refresh())
        return self.known_now()

    def known_now(self) -> tuple[TeamSession, ...]:
        return tuple(session for _, session in self._rooms.values())

    async def refresh(self) -> tuple[TeamSession, ...]:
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

    async def _listed(self, channel: str) -> dict[str, tuple[str, TeamSession]]:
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
        found: dict[str, tuple[str, TeamSession]] = {}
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
                session = TeamSession(
                    room=room.id,
                    owner=names.get(room.owner_account_id, "someone"),
                    repo=room.repo or room.title or room.id,
                    title=room.title,
                    agent=None,
                    status=room.status.value,
                )
                found[room.id] = (item.id, session)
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
        self, session: TeamSession, text: str, emit: Callable[[str], None], cancel: asyncio.Event
    ) -> str:
        shown = self._rooms.get(session.room)
        if shown is None:
            raise NoAnswer(f"{session.label} is not running any more")
        try:
            given = await self._client.room_pass(shown[0], session.room)
        except HubRefused as refused:
            raise NoAnswer(f"{session.label} cannot be joined: {refused}") from None
        except HubUnreachable:
            raise NoAnswer("the hub did not answer, so the session could not be joined") from None

        def prove(room: str, url: str) -> HubProof:
            return self._client.join_proof(given.room_pass, url, room)

        client = SessionClient(JoinLink.parse(given.url), name="session", client=CLIENT, hub=prove)
        return await converse(client, session, text, self._repo(), emit, cancel)


async def converse(
    client: SessionClient,
    session: TeamSession,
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
    session: TeamSession,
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
    raise NoAnswer(f"the connection to {session.label} closed before it answered")
