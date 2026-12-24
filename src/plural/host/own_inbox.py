"""The inbox of the signed-in person, for their own agent (ADR 0063)."""

import uuid
from collections.abc import Callable, Sequence
from typing import Final, Literal
from urllib.parse import urlencode

from pydantic import BaseModel, ValidationError

from plural.agent.tools.extra.own_inbox import InboxUnavailable, Waiting
from plural.host.hub import HubRefused, HubUnreachable
from plural.host.org_context import Forward
from plural.protocol.hub import (
    InboxAction,
    InboxItem,
    InboxKind,
    InboxPage,
    InboxState,
    InboxVerb,
    OrgMemberPage,
    TeamTask,
    TeamTaskInbox,
)
from plural.protocol.models import SessionState

OPEN: Final = (InboxState.NEW, InboxState.SEEN, InboxState.ACCEPTED)
NAMES: Final[dict[InboxKind, str]] = {
    InboxKind.MESSAGE: "note",
    InboxKind.ASK: "question",
    InboxKind.TASK: "request to do",
    InboxKind.REVIEW: "request to check",
    InboxKind.HANDOFF: "request to hand work over",
}
PAGES: Final = 5
SHOWN: Final = 40
NO_ANSWER: Final = "the hub did not answer, try again later"
UNSURE: Final = (
    "the hub did not answer, so it may or may not have been sent: look with `inbox_list` first"
)
WATCHED: Final = (
    "other people are in this session and would read the person's inbox here. Open it on their own "
    "screen with `open_in_plural` instead"
)


class HubInbox:
    def __init__(self, client: Forward, state: Callable[[], SessionState]) -> None:
        self._client = client
        self._state = state

    def _alone(self) -> None:
        # Whoever is away reads the session when they are back, so they count too.
        if len(self._state().participants) > 1:
            raise InboxUnavailable(WATCHED)

    async def waiting(self) -> Sequence[Waiting]:
        self._alone()
        items = [item for item in await self._items() if item.state in OPEN]
        tasks = await self._tasks()
        names = await self._names(
            {item.organization_id for item in items}
            | {task.organization_id for task in (*tasks.offered, *tasks.reviews)}
        )

        def called(account: str | None) -> str:
            return names.get(account or "", account or "somebody")

        def of_task(task: TeamTask, kind: str, sender: str | None) -> Waiting:
            title = f"t{task.number} {task.title}"
            return Waiting(f"task {task.id}", kind, called(sender), title)

        found = [
            *(of_task(t, "task offered", t.offered_by) for t in tasks.offered),
            *(of_task(t, "review asked", t.taken_by) for t in tasks.reviews),
            *(Waiting(i.id, NAMES[i.kind], called(i.from_account), i.text) for i in items),
        ]
        return found[:SHOWN]

    async def answer(self, item: str, verb: Literal["answer", "decline", "done"], text: str) -> str:
        found = next((held for held in await self._items() if held.id == item), None)
        if found is None:
            raise InboxUnavailable(f"their inbox has no item {item}: look with `inbox_list`")
        body = InboxAction(verb=InboxVerb(verb), text=text.strip())
        data = body.model_dump_json(exclude_unset=True).encode()
        path, key = f"/v1/inbox/items/{item}/actions", uuid.uuid4().hex
        try:
            await self._ask("POST", path, InboxItem, data=data, key=key)
        except HubUnreachable:
            # The answer may be what was lost: with the same key the hub does it only once.
            try:
                await self._ask("POST", path, InboxItem, data=data, key=key)
            except HubUnreachable:
                raise InboxUnavailable(UNSURE) from None
        names = await self._names({found.organization_id})
        return names.get(found.from_account, found.from_account)

    async def _items(self) -> list[InboxItem]:
        items: list[InboxItem] = []
        cursor: str | None = None
        for _ in range(PAGES):
            query = urlencode({"limit": "100"} | ({"cursor": cursor} if cursor else {}))
            page = await self._get("/v1/inbox", InboxPage, query)
            items += page.items
            if (cursor := page.next_cursor) is None:
                break
        return items

    async def _tasks(self) -> TeamTaskInbox:
        try:
            return await self._ask("GET", "/v1/tasks/inbox", TeamTaskInbox)
        except HubUnreachable:
            raise InboxUnavailable(NO_ANSWER) from None
        except NotThere:
            # A hub without tasks still has an inbox.
            return TeamTaskInbox(offered=(), reviews=(), news=())

    async def _names(self, organizations: set[str]) -> dict[str, str]:
        names: dict[str, str] = {}
        for organization in organizations:
            cursor: str | None = None
            while True:
                query = urlencode({"cursor": cursor}) if cursor else ""
                page = await self._get(f"/v1/orgs/{organization}/members", OrgMemberPage, query)
                names |= {member.account_id: member.name for member in page.items}
                if (cursor := page.next_cursor) is None:
                    break
        return names

    async def _get[T: BaseModel](self, path: str, answer: type[T], query: str = "") -> T:
        try:
            return await self._ask("GET", path, answer, query=query)
        except HubUnreachable:
            raise InboxUnavailable(NO_ANSWER) from None

    async def _ask[T: BaseModel](
        self,
        method: str,
        path: str,
        answer: type[T],
        *,
        data: bytes = b"",
        query: str = "",
        key: str | None = None,
    ) -> T:
        try:
            reply = await self._client.forward(method, path, data, query=query, idempotency_key=key)
            return answer.model_validate_json(reply)
        except HubRefused as error:
            refused = NotThere if error.status in (404, 405) else InboxUnavailable
            raise refused(f"the hub refused it: {error}") from None
        except ValidationError:
            raise HubUnreachable("the hub sent an answer this version cannot read") from None


class NotThere(InboxUnavailable):
    """The hub has no such address, or no such item."""
