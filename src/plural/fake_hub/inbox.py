"""The inbox between colleagues on the public fake (ADR 0026).

It keeps the rules a real hub must keep: only members of one organization write to each other, only
the addressee acts on an item, a private room is never named, and the limits hold.
"""

from datetime import timedelta
from typing import TYPE_CHECKING

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from plural.protocol.hub import (
    CardRef,
    InboxAction,
    InboxEvent,
    InboxItem,
    InboxItemCreate,
    InboxKind,
    InboxPage,
    InboxState,
    InboxVerb,
    QuoteRef,
    RoomRef,
)

if TYPE_CHECKING:
    from plural.fake_hub.app import FakeHub

PER_DAY = 60
OPEN_PER_PAIR = 20
OPEN_PER_ADDRESSEE = 300
OPEN = frozenset({InboxState.NEW, InboxState.SEEN, InboxState.SNOOZED})


def _error(status: int, code: str, message: str) -> Exception:
    from plural.fake_hub.app import FakeHubError

    return FakeHubError(status, code, message)


def _not_found() -> Exception:
    return _error(404, "not_found", "organization not found")


class FakeInbox:
    def __init__(self, hub: "FakeHub") -> None:
        self.hub = hub
        self.items: dict[str, InboxItem] = {}
        # Items the hub made when a person resolved one. They are not a sender's own sends, or
        # answering would use up the answerer's limit to the asker.
        self.replies: set[str] = set()

    def forget_member(self, organization_id: str, account: str) -> None:
        """Whoever leaves takes the items to and from them with them."""
        for item in list(self.items.values()):
            if item.organization_id == organization_id and account in (
                item.from_account,
                item.to_account,
            ):
                del self.items[item.id]

    def _view(self, item: InboxItem) -> InboxItem:
        """A snoozed item comes back as new when its time is up, without anyone writing."""
        until = item.snoozed_until
        if item.state == InboxState.SNOOZED and until is not None and until <= self.hub.clock():
            return item.model_copy(update={"state": InboxState.NEW, "snoozed_until": None})
        return item

    def _shared_rooms(self, organization_id: str) -> set[str]:
        channels = {
            c.id for c in self.hub.channels.values() if c.organization_id == organization_id
        }
        return {r.id for r in self.hub.rooms.values() if r.channel_id in channels}

    def _check_attachments(self, made: InboxItemCreate) -> None:
        shared = self._shared_rooms(made.organization_id)
        for attachment in made.attachments:
            if isinstance(attachment, (RoomRef, CardRef)) and attachment.room_id not in shared:
                raise _error(
                    422, "private_room", "only a room shared in this organization can be attached"
                )

    def _check_limits(self, made: InboxItemCreate, sender: str) -> None:
        now = self.hub.clock()
        pair = [
            self._view(i)
            for i in self.items.values()
            if i.organization_id == made.organization_id
            and i.from_account == sender
            and i.to_account == made.to_account
            and i.id not in self.replies
        ]
        if sum(i.created_at > now - timedelta(days=1) for i in pair) >= PER_DAY:
            raise _error(429, "daily_limit", "too many items to this person today")
        if sum(i.state in OPEN for i in pair) >= OPEN_PER_PAIR:
            raise _error(429, "open_limit", "this person has too many of your items open")
        if self._waiting_for(made.to_account) >= OPEN_PER_ADDRESSEE:
            raise _error(429, "inbox_full", "this person cannot take more items now")

    def _waiting_for(self, account: str) -> int:
        return sum(
            self._view(i).state in OPEN for i in self.items.values() if i.to_account == account
        )

    def _add(self, **fields: object) -> InboxItem:
        now = self.hub.clock()
        item = InboxItem.model_validate(
            {
                "id": self.hub._id("itm"),  # pyright: ignore[reportPrivateUsage]
                "state": InboxState.NEW,
                "created_at": now,
                "updated_at": now,
                **fields,
            }
        )
        self._keep(item)
        return item

    def _keep(self, item: InboxItem) -> None:
        self.items[item.id] = item
        only = frozenset({item.from_account, item.to_account})
        self.hub.chat.tell(item.organization_id, InboxEvent(item=item), only)

    async def _required_key(self, request: Request) -> None:
        if request.headers.get("idempotency-key") is None:
            raise _error(400, "idempotency_key_required", "send an Idempotency-Key")

    async def create(self, request: Request) -> Response:
        hub = self.hub
        account, _, _ = await hub._identity(request)  # pyright: ignore[reportPrivateUsage]
        await self._required_key(request)
        token, replay = await hub._idempotent(request, account)  # pyright: ignore[reportPrivateUsage]
        if replay is not None:
            return replay
        made = await hub._body(request, InboxItemCreate)  # pyright: ignore[reportPrivateUsage]
        hub._member(made.organization_id, account)  # pyright: ignore[reportPrivateUsage]
        hub._member(made.organization_id, made.to_account)  # pyright: ignore[reportPrivateUsage]
        if made.to_account == account:
            raise _not_found()
        self._check_attachments(made)
        self._check_limits(made, account)
        item = self._add(
            organization_id=made.organization_id,
            from_account=account,
            from_room=made.from_room,
            to_account=made.to_account,
            to_room=made.to_room,
            kind=made.kind,
            text=made.text,
            attachments=made.attachments,
        )
        return hub._remember(token, item, 201)  # pyright: ignore[reportPrivateUsage]

    async def mine(self, request: Request) -> Response:
        hub = self.hub
        account, _, _ = await hub._identity(request)  # pyright: ignore[reportPrivateUsage]
        wanted = request.query_params.get("state")
        try:
            state = None if wanted is None else InboxState(wanted)
        except ValueError:
            raise _error(400, "bad_state", "that is not a state of an item") from None
        seen = [self._view(i) for i in self.items.values() if i.to_account == account]
        records = [(i.id, i) for i in seen if state is None or i.state == state]
        page, cursor = hub._page(request, records)  # pyright: ignore[reportPrivateUsage]
        return hub._json(InboxPage(items=page, next_cursor=cursor))  # pyright: ignore[reportPrivateUsage]

    async def sent(self, request: Request) -> Response:
        """What the caller sent, in the order of the inbox. The hub's own replies
        are not sends of the one who answered. A snooze is the addressee's: the sender sees seen."""
        hub = self.hub
        account, _, _ = await hub._identity(request)  # pyright: ignore[reportPrivateUsage]
        mine = [
            self._for_sender(self._view(i))
            for i in self.items.values()
            if i.from_account == account and i.reply_to is None
        ]
        records = [(i.id, i) for i in mine]
        page, cursor = hub._page(request, records)  # pyright: ignore[reportPrivateUsage]
        return hub._json(InboxPage(items=page, next_cursor=cursor))  # pyright: ignore[reportPrivateUsage]

    @staticmethod
    def _for_sender(item: InboxItem) -> InboxItem:
        if item.state == InboxState.SNOOZED:
            return item.model_copy(update={"state": InboxState.SEEN, "snoozed_until": None})
        return item

    def _tell_sender(self, item: InboxItem, text: str) -> None:
        reply = self._add(
            organization_id=item.organization_id,
            from_account=item.to_account,
            to_account=item.from_account,
            kind=InboxKind.MESSAGE,
            text=text,
            reply_to=item.id,
            # The sender's inbox does not hold what they sent, so the reply carries it.
            attachments=(QuoteRef(text=item.text[:4000], source=item.kind.value),),
        )
        self.replies.add(reply.id)

    def _bad_state(self, item: InboxItem) -> Exception:
        return _error(409, "bad_state", f"an item that is {item.state.value} cannot do that")

    def _apply(self, item: InboxItem, account: str, act: InboxAction) -> InboxItem:
        """The item after the action; raises when the action does not fit it."""
        now = self.hub.clock()
        change: dict[str, object]
        verb = act.verb
        if verb == InboxVerb.WITHDRAW:
            if item.from_account != account:
                raise _not_found()
            # Until the addressee has acted on it; putting it off is not acting on it.
            if item.state not in OPEN:
                raise self._bad_state(item)
            return item.model_copy(
                update={"state": InboxState.WITHDRAWN, "snoozed_until": None, "updated_at": now}
            )
        if item.to_account != account:
            raise _not_found()
        if verb == InboxVerb.SEEN and item.state == InboxState.SEEN:
            return item
        if item.kind == InboxKind.MESSAGE:
            # A message asks nothing: `done` puts it away and tells nobody, so two people do not
            # send each other "done" for ever.
            if verb == InboxVerb.DECLINE:
                raise self._bad_state(item)
            if verb == InboxVerb.DONE:
                if item.state not in OPEN:
                    raise self._bad_state(item)
                change = {"state": InboxState.DONE, "snoozed_until": None, "updated_at": now}
                return item.model_copy(update=change)
        if verb == InboxVerb.DONE:
            if item.state != InboxState.ACCEPTED:
                raise self._bad_state(item)
            return self._finish(item, InboxState.DONE, act.text or "Done")
        if verb == InboxVerb.ANSWER:
            if item.state not in OPEN and item.state != InboxState.ACCEPTED:
                raise self._bad_state(item)
            return self._finish(item, InboxState.ANSWERED, act.text or "")
        if item.state not in OPEN:
            raise self._bad_state(item)
        change = {"updated_at": now}
        if verb == InboxVerb.SEEN:
            change.update(state=InboxState.SEEN, snoozed_until=None)
        elif verb == InboxVerb.SNOOZE:
            if act.snooze_until is None or act.snooze_until <= now:
                raise _error(422, "bad_time", "snooze until a time that has not come")
            change.update(state=InboxState.SNOOZED, snoozed_until=act.snooze_until)
        elif verb == InboxVerb.ACCEPT:
            change.update(state=InboxState.ACCEPTED, snoozed_until=None)
        elif verb == InboxVerb.DECLINE:
            return self._finish(item, InboxState.DECLINED, act.text or "Declined")
        elif verb == InboxVerb.PASS_ON:
            return self._pass_on(item, act)
        return item.model_copy(update=change)

    def _finish(self, item: InboxItem, state: InboxState, text: str) -> InboxItem:
        done = item.model_copy(
            update={
                "state": state,
                "result": text,
                "snoozed_until": None,
                "updated_at": self.hub.clock(),
            }
        )
        self._tell_sender(item, text)
        return done

    def _pass_on(self, item: InboxItem, act: InboxAction) -> InboxItem:
        target = act.pass_to_account
        assert target is not None
        self.hub._member(item.organization_id, target)  # pyright: ignore[reportPrivateUsage]
        if target in (item.to_account, item.from_account):
            raise _error(422, "bad_target", "pass it to someone else")
        if self._waiting_for(target) >= OPEN_PER_ADDRESSEE:
            raise _error(429, "inbox_full", "this person cannot take more items now")
        self._add(
            organization_id=item.organization_id,
            from_account=item.from_account,
            from_room=item.from_room,
            to_account=target,
            kind=item.kind,
            text=item.text,
            attachments=item.attachments,
        )
        return item.model_copy(
            update={
                "state": InboxState.DECLINED,
                "result": act.text or "Passed on",
                "updated_at": self.hub.clock(),
            }
        )

    async def act(self, request: Request) -> Response:
        hub = self.hub
        account, _, _ = await hub._identity(request)  # pyright: ignore[reportPrivateUsage]
        await self._required_key(request)
        token, replay = await hub._idempotent(request, account)  # pyright: ignore[reportPrivateUsage]
        if replay is not None:
            return replay
        found = self.items.get(str(request.path_params["item"]))
        act = await hub._body(request, InboxAction)  # pyright: ignore[reportPrivateUsage]
        if found is None or account not in (found.to_account, found.from_account):
            raise _not_found()
        item = self._view(found)
        changed = self._apply(item, account, act)
        if changed != found:
            self._keep(changed)
        return hub._remember(token, self.items[item.id], 200)  # pyright: ignore[reportPrivateUsage]

    def routes(self) -> list[Route]:
        return [
            Route("/v1/inbox", self.mine, methods=["GET"]),
            Route("/v1/inbox/sent", self.sent, methods=["GET"]),
            Route("/v1/inbox/items", self.create, methods=["POST"]),
            Route("/v1/inbox/items/{item}/actions", self.act, methods=["POST"]),
        ]
