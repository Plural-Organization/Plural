"""What a room's agent knows of its organization (ADR 0027): the pinned pages of the organization
and of the room's channel go into the system prompt, and the agent searches and reads the rest.

Only a room shown in a channel has an organization. The host asks the hub as the signed-in account,
so the agent sees what its owner may see, and asks again every half minute so an edit reaches the
next run.
"""

import asyncio
import time
import uuid
from collections.abc import Callable
from typing import Final, Protocol
from urllib.parse import quote

import structlog

from plural.agent.prompts import tag
from plural.agent.tools.extra.org_context import OrgContextUnavailable
from plural.host.hub import HubRefused, HubUnreachable
from plural.protocol.hub import (
    CONTEXT_PINNED_MAX,
    ContextBrief,
    ContextEntry,
    ContextEntryCreate,
    ContextSearchPage,
    ContextSource,
)

log = structlog.get_logger(__name__)

REFRESH_S: Final = 30.0
# The hub gives each connector 8 seconds and names those that were late: it is waited for past that,
# or one slow service would lose the pages too.
SEARCH_TIMEOUT_S: Final = 20.0
# Both levels together; each level is held to CONTEXT_PINNED_MAX by the hub already.
BRIEF_CHARS: Final = 2 * CONTEXT_PINNED_MAX + 2_000
# How many searched services are named in the system prompt.
SEARCHED_NAMED: Final = 20
CUT: Final = "\n[the pinned context was cut here; search for the rest]"


class Forward(Protocol):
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
        """The hub's answer. Raises `HubUnreachable` or `HubRefused`."""
        ...


def brief_text(brief: ContextBrief) -> str | None:
    """The pinned pages as the system prompt reads them, and the services a search covers; None
    when nothing is pinned and no service is searched."""
    if not brief.organization and not brief.channel and not brief.searched:
        return None

    def level(scope: str, pages: tuple[ContextEntry, ...]) -> list[str]:
        return [
            tag(
                "page",
                p.body.strip(),
                id=p.id,
                title=f"{p.icon} {p.title}".strip() if p.icon else p.title,
                scope=scope,
            )
            for p in pages
        ]

    parts: list[str] = []
    if brief.organization or brief.channel:
        parts = [
            "Pages your organization pinned for its agents, the organization's first, then the "
            "channel's. The channel's pages refine the organization's where they differ. More "
            "pages are found with context_search. When an answer rests on a page, name it.",
            *level("organization", brief.organization),
            *level("channel", brief.channel),
        ]
    text = "\n\n".join(parts)
    if len(text) > BRIEF_CHARS:
        text = text[: BRIEF_CHARS - len(CUT)] + CUT
    if brief.searched:
        # After the cut, so a long page never hides which services a search reaches.
        services = ", ".join(title.strip() for title in brief.searched[:SEARCHED_NAMED])
        covers = (
            f"context_search also searches these services of the team: {services}. For a "
            "question about the team's work that one of them would hold, search before you "
            "answer."
        )
        text = f"{text}\n\n{covers}" if text else covers
    return tag("team_context", text)


class OrgContext:
    """The pinned pages for the system prompt, and search and reading for the agent's tools."""

    def __init__(
        self,
        client: Forward,
        channel: Callable[[], str | None] = lambda: None,
        *,
        room: str | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client = client
        self._channel = channel
        self._room = room
        self._organization: str | None = None
        self._clock = clock
        self._text: str | None = None
        self._for: str | None = None
        self._at = float("-inf")

    def follow(self, channel: Callable[[], str | None]) -> None:
        """Where the room is shown, once the host knows; None when the hub stops showing it."""
        self._channel = channel

    def describe(self) -> str | None:
        """What the system prompt holds of the organization; the last answer the hub gave."""
        return self._text if self._for == self._channel() else None

    def organization(self) -> str | None:
        """The organization of the room's channel, once the hub has said it."""
        return self._organization

    def _where(self) -> str:
        channel = self._channel()
        if not channel:
            raise OrgContextUnavailable(
                "this room is not shown in a channel, so it has no organization context"
            )
        return channel

    async def refresh(self) -> None:
        channel = self._channel()
        if not channel:
            self._text, self._for = None, None
            return
        try:
            reply = await self._client.forward("GET", f"/v1/channels/{channel}/context/brief")
            brief = ContextBrief.model_validate_json(reply)
            self._text = brief_text(brief)
            self._organization = brief.organization_id
            self._for = channel
            self._at = self._clock()
        except (HubUnreachable, HubRefused) as error:
            # The last answer stays: a page pinned a minute ago is still the organization's.
            log.warning("org_context.not_refreshed", reason=str(error))

    async def run(self) -> None:
        while True:
            await self.refresh()
            await asyncio.sleep(REFRESH_S)

    async def search(self, query: str) -> ContextSearchPage:
        channel = self._where()
        try:
            reply = await self._client.forward(
                "GET",
                f"/v1/channels/{channel}/context/search",
                query=f"q={quote(query)}&live=1",
                timeout=SEARCH_TIMEOUT_S,
            )
        except (HubUnreachable, HubRefused) as error:
            raise OrgContextUnavailable(f"the hub did not answer the search: {error}") from None
        return ContextSearchPage.model_validate_json(reply)

    async def read(self, page: str) -> ContextEntry:
        self._where()
        try:
            reply = await self._client.forward("GET", f"/v1/context/{quote(page)}")
        except HubRefused as error:
            if error.status == 404:
                raise OrgContextUnavailable(f"there is no page {page}") from None
            raise OrgContextUnavailable(f"the hub did not give the page: {error}") from None
        except HubUnreachable as error:
            raise OrgContextUnavailable(f"the hub did not give the page: {error}") from None
        return ContextEntry.model_validate_json(reply)

    async def propose(
        self, title: str, body: str, icon: str | None, organization: bool
    ) -> ContextEntry:
        channel = self._where()
        if organization and self._organization is None:
            await self.refresh()
        if organization and self._organization is None:
            raise OrgContextUnavailable("the hub did not say which organization this channel is in")
        path = (
            f"/v1/orgs/{self._organization}/context"
            if organization
            else f"/v1/channels/{channel}/context"
        )
        asked = ContextEntryCreate(
            title=title,
            body=body,
            icon=icon or None,
            proposed=True,
            source=ContextSource(room_id=self._room, by="agent"),
        )
        try:
            reply = await self._client.forward(
                "POST",
                path,
                asked.model_dump_json(exclude_defaults=True).encode(),
                idempotency_key=uuid.uuid4().hex,
            )
        except (HubUnreachable, HubRefused) as error:
            raise OrgContextUnavailable(f"the hub did not take the suggestion: {error}") from None
        return ContextEntry.model_validate_json(reply)
