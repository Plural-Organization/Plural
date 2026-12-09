"""The agent's way to a colleague's inbox: the people of this account's organizations, and the hub
that takes the item (ADR 0026)."""

import json
import secrets
from urllib.parse import urlencode

from plural.agent.tools.extra.colleagues import Kind, NotSent
from plural.host.hub import HubClient, HubRefused, HubUnreachable
from plural.protocol.hub import (
    InboxItemCreate,
    InboxKind,
    OrganizationPage,
    OrgMemberPage,
)


class HubColleagues:
    def __init__(self, client: HubClient) -> None:
        self._client = client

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
            found: dict[str, tuple[str, str]] = {}
            me: set[str] = set()
            for page in await self._pages("/v1/orgs"):
                for view in OrganizationPage.model_validate_json(page).items:
                    organization = view.organization.id
                    me.add(view.me.account_id)
                    for part in await self._pages(f"/v1/orgs/{organization}/members"):
                        for member in OrgMemberPage.model_validate_json(part).items:
                            if wanted in (member.name.lower(), member.account_id.lower()):
                                found[member.account_id] = (organization, member.name)
            found = {account: item for account, item in found.items() if account not in me}
            if not found:
                raise NotSent(f"nobody in your organizations is called {person}")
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
            await self._client.forward(
                "POST",
                "/v1/inbox/items",
                body.model_dump_json(exclude_unset=True).encode(),
                idempotency_key=secrets.token_urlsafe(16),
            )
        except HubRefused as error:
            raise NotSent(f"the hub refused it: {error}") from error
        except HubUnreachable as error:
            raise NotSent("the hub did not answer, try again later") from error
        return name
