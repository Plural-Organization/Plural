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
from plural.client.connection import CommandRejected
from plural.client.reconnect import JoinLink, SessionClient
from plural.host.team import DirectoryClient, TeamError, TeamStore
from plural.protocol.commands import ClientInfo, PeerAsk, TeamProof
from plural.protocol.events import PeerAnswered, PeerResolved, ToolStarted
from plural.protocol.team import EndpointKind, SessionCard
from plural.security.identity import build_team_proof

log = structlog.get_logger(__name__)

REFRESH_S: Final = 30.0
ANSWER_WAIT_S: Final = 30 * 60
CLIENT: Final = ClientInfo(kind="session", version="1")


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
        waiting = asyncio.ensure_future(self._converse(client, session, text, emit))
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

    async def _converse(
        self, client: SessionClient, session: TeamSession, text: str, emit: Callable[[str], None]
    ) -> str:
        asked = False
        try:
            async for event in client.events():
                me = client.projection.me_id
                if not asked and me is not None:
                    asked = True
                    await client.send(PeerAsk(text=text, from_repo=self._repo()))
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
                            raise NoAnswer(
                                f"{session.label} could not answer: {error or 'no answer'}"
                            )
                        return answer
                    case _:
                        pass
        except CommandRejected as rejected:
            raise NoAnswer(f"{session.label} refused the ask: {rejected.error.message}") from None
        raise NoAnswer(f"the connection to {session.label} closed before it answered")


def _session(card: SessionCard) -> TeamSession:
    return TeamSession(
        room=card.room,
        owner=card.owner,
        repo=card.repo,
        title=card.title,
        agent=card.agent,
        status=card.status.value,
    )
