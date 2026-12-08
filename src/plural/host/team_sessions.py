"""The team's other sessions, for the agent's ask_session tool: the list comes from the team's
directory, and an ask joins the other session through the team, as a member, sends it, and waits
for that session's agent to answer."""

import asyncio
import secrets
import time
from collections.abc import Callable
from contextlib import suppress
from typing import Final

import structlog

from plural.agent.tools.extra.sessions import NoAnswer, TeamSession
from plural.client.reconnect import JoinLink, SessionClient
from plural.host.org_sessions import CLIENT, converse
from plural.host.team import DirectoryClient, TeamError, TeamStore
from plural.protocol.commands import TeamProof
from plural.protocol.team import EndpointKind, SessionCard
from plural.security.identity import build_team_proof

log = structlog.get_logger(__name__)

REFRESH_S: Final = 30.0


class TeamSessions:
    def __init__(self, store: TeamStore, *, room: str, repo: Callable[[], str | None]) -> None:
        self._store = store
        self._room = room
        self._repo = repo
        self._cards: dict[str, SessionCard] = {}
        self._at = 0.0
        self._refreshing: asyncio.Task[object] | None = None

    def known(self) -> tuple[TeamSession, ...]:
        # The list is read when the tool is described; a stale one refreshes in the background.
        if time.monotonic() - self._at > REFRESH_S and (
            self._refreshing is None or self._refreshing.done()
        ):
            with suppress(RuntimeError):
                self._refreshing = asyncio.get_running_loop().create_task(self.refresh())
        return tuple(_session(card) for card in self._cards.values())

    async def refresh(self) -> tuple[TeamSession, ...]:
        profile = self._store.load()
        if profile is None:
            return ()
        try:
            listing = await DirectoryClient(self._store, profile).sessions()
        except (TeamError, OSError) as error:
            log.warning("team_sessions.refresh_failed", error=str(error))
            return self.known_now()
        self._cards = {card.room: card for card in listing.sessions if card.room != self._room}
        self._at = time.monotonic()
        return self.known_now()

    def known_now(self) -> tuple[TeamSession, ...]:
        return tuple(_session(card) for card in self._cards.values())

    async def ask(
        self, session: TeamSession, text: str, emit: Callable[[str], None], cancel: asyncio.Event
    ) -> str:
        card = self._cards.get(session.room)
        profile = self._store.load()
        if card is None or profile is None:
            raise NoAnswer(f"{session.label} is not running any more")
        endpoint = next(
            (item for item in card.endpoints if item.kind is EndpointKind.RELAY), card.endpoints[0]
        )
        identity = self._store.identity()

        def prove(room: str, url: str) -> TeamProof:
            return build_team_proof(
                identity,
                profile.certificate,
                url,
                room,
                timestamp=int(time.time()),
                nonce=secrets.token_hex(8),
            )

        client = SessionClient(
            JoinLink.parse(endpoint.url),
            name=profile.member.name[:40],
            client=CLIENT,
            team=prove,
        )
        return await converse(client, session, text, self._repo(), emit, cancel)


def _session(card: SessionCard) -> TeamSession:
    return TeamSession(
        room=card.room,
        owner=card.owner,
        repo=card.repo,
        title=card.title,
        agent=card.agent,
        status=card.status.value,
    )
