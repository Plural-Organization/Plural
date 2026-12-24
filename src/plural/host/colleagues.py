"""The agent's way to a colleague's inbox: the people of this account's organizations, and the hub
that takes the item (ADR 0026)."""

import json
import secrets
from typing import Final
from urllib.parse import urlencode

from plural.agent.tools.extra.colleagues import MAX_TEXT, Kind, NotSent
from plural.host.hub import HubClient, HubRefused, HubUnreachable
from plural.protocol.hub import (
    InboxItemCreate,
    InboxKind,
    OrganizationPage,
    OrgMemberPage,
)

# How many people a name that fits nobody is answered with.
NAMED: Final = 40
HANDOFF_AS_TASK = (
    "Hand over your work on this so I can go on with it: the branch, whether it is pushed, "
    "what is done, what is left and how to check it."
)


class HubColleagues:
    def __init__(self, client: HubClient) -> None:
        self._client = client

    async def _post(self, body: InboxItemCreate) -> None:
        await self._client.forward(
            "POST",
            "/v1/inbox/items",
            body.model_dump_json(exclude_unset=True).encode(),
            idempotency_key=secrets.token_urlsafe(16),
        )

    async def _pages(self, path: str) -> list[bytes]:
        pages: list[bytes] = []
        cursor: str | None = None
        while True:
            query = "" if cursor is None else urlencode({"cursor": cursor})
            reply = await self._client.forward("GET", path, query=query)
            pages.append(reply)
            cursor = json.loads(reply).get("next_cursor")
            if not cursor:
                return pages

    async def send(self, person: str, kind: Kind, text: str, room: str | None) -> str:
        wanted = person.strip().lstrip("@").lower()
        try:
            people: dict[str, tuple[str, str]] = {}
            me: set[str] = set()
            for page in await self._pages("/v1/orgs"):
                for view in OrganizationPage.model_validate_json(page).items:
                    organization = view.organization.id
                    me.add(view.me.account_id)
                    for part in await self._pages(f"/v1/orgs/{organization}/members"):
                        for member in OrgMemberPage.model_validate_json(part).items:
                            people[member.account_id] = (organization, member.name)
            others = {account: item for account, item in people.items() if account not in me}
            found = {
                account: item
                for account, item in others.items()
                if wanted in (item[1].lower(), account.lower())
            }
            # "Aliya" for "Aliya Karimova", as people say it.
            found = found or {
                account: item
                for account, item in others.items()
                if wanted in item[1].lower().split()
            }
            if not found:
                # A name may be said in another alphabet than it is written in.
                names = ", ".join(sorted({name for _, name in others.values()})[:NAMED])
                there = f"There are: {names}" if names else "There is nobody else there"
                raise NotSent(
                    f"nobody in your organizations is called {person}. {there}. If one of them "
                    "is surely meant, use that name; else ask the person"
                )
            if len(found) > 1:
                raise NotSent(f"more than one person is called {person}: use their account id")
            ((account, (organization, name)),) = found.items()
            body = InboxItemCreate(
                organization_id=organization,
                to_account=account,
                from_room=room if room and room.startswith("r_") else None,
                kind=InboxKind(kind),
                text=text,
            )
            try:
                await self._post(body)
            except HubRefused as refused:
                if body.kind is not InboxKind.HANDOFF or refused.status != 422:
                    raise
                # A hub older than the handoff kind takes it as a task that says what it is.
                as_task = f"{HANDOFF_AS_TASK}\n\n{text}"[:MAX_TEXT]
                await self._post(body.model_copy(update={"kind": InboxKind.TASK, "text": as_task}))
        except HubRefused as error:
            raise NotSent(f"the hub refused it: {error}") from error
        except HubUnreachable as error:
            raise NotSent("the hub did not answer, try again later") from error
        return name
