# pyright: reportPrivateUsage=false
# The chat half of the fake hub, kept in its own file: it is one object with `FakeHub` and uses its
# helpers (identity, pages, idempotency) as its own.
"""Profiles, presence, channel chat, topics and the event stream of the fake hub (ADR 0026).

Everything is kept in memory, like the rest of the fake. Events are numbered per hub and kept per
organization, the last `KEEP` of them; a client that falls further behind is told to load again.
"""

import asyncio
import base64
import binascii
import json
import re
from collections.abc import Iterable
from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from plural.protocol.hub import (
    ATTACHMENT_MAX_BYTES,
    PLURAL_ACCOUNT,
    Attachment,
    AttachmentData,
    AttachmentUpload,
    Channel,
    ChannelEvent,
    ChatMessage,
    ConnectorConsentEvent,
    ContextEvent,
    Conversation,
    ConversationCreate,
    ConversationEvent,
    ConversationPage,
    FileEvent,
    Ground,
    HubEvent,
    HubEventPage,
    InboxEvent,
    MemberEvent,
    MessageCreate,
    MessageEdit,
    MessageEvent,
    MessagePage,
    OrgMember,
    OrgProfileUpdate,
    OrgRole,
    Presence,
    PresenceUpdate,
    Profile,
    ProfileEvent,
    ProfilePage,
    ProfileUpdate,
    Reaction,
    ReactionToggle,
    RemovedEvent,
    RoomRequestEvent,
    TaskEvent,
    Topic,
    TopicCreate,
    TopicEvent,
    TopicPage,
    TopicUpdate,
    Typing,
    TypingEvent,
)
from plural.security.tokens import b64decode, b64encode

if TYPE_CHECKING:
    from plural.fake_hub.app import FakeHub

KEEP = 1000
# An app that has not asked for events for this long is no longer online.
SEEN_FOR = timedelta(seconds=70)
TYPING_FOR = timedelta(seconds=8)
# What one person may have uploaded and used nowhere, and how long such a leftover is kept.
UNSENT_LIMIT = 20
UNSENT_KEPT = timedelta(hours=24)
WAIT_MAX_S = 30.0
PAGE = 50
_CURSOR = re.compile(r"^[0-9]{1,12}$")
# The most events one answer carries; what the contract allows.
EVENTS_PAGE = 500


def _subject(event: HubEvent) -> tuple[str, str] | None:
    """What an event is about, so a reader is told of it once; None for a typing note."""
    match event:
        case MessageEvent():
            return event.kind, event.message.id
        case TopicEvent():
            return event.kind, event.topic.id
        case ProfileEvent():
            return event.kind, event.profile.account_id
        case MemberEvent():
            return event.kind, event.member.account_id
        case ChannelEvent():
            return event.kind, event.channel.id
        case ContextEvent():
            return event.kind, event.entry.id
        case ConversationEvent():
            return event.kind, event.conversation.id
        case RoomRequestEvent():
            return event.kind, event.request.id
        case ConnectorConsentEvent():
            return event.kind, event.consent.id
        case InboxEvent():
            return event.kind, event.item.id
        case TaskEvent():
            return event.kind, event.task.id
        case FileEvent():
            return event.kind, event.file.id
        case RemovedEvent():
            return event.kind, event.id
        case TypingEvent():
            return None


class Chat:
    """The chat half of the fake hub; it shares the organizations, members and channels of `hub`."""

    def __init__(self, hub: "FakeHub") -> None:
        self.hub = hub
        self.profiles: dict[str, Profile] = {}
        # What each person picked, and when their app last asked for events.
        self.chosen: dict[str, Presence] = {}
        self.seen: dict[str, datetime] = {}
        # What colleagues were last told, so a lapse is announced once.
        self.shown: dict[str, Presence] = {}
        self.messages: dict[str, ChatMessage] = {}
        # The messages of a channel's chat (topic None) or of one topic, oldest first.
        self.threads: dict[tuple[str, str | None], list[str]] = {}
        self.topics: dict[str, Topic] = {}
        # Direct messages (plan stage 2): their chat is kept like a channel's, under their id.
        self.conversations: dict[str, Conversation] = {}
        # Uploaded bytes, who uploaded them and when, and whether a message took them yet.
        self.files: dict[str, tuple[Attachment, bytes, str, datetime]] = {}
        self.sent_files: set[str] = set()
        # Each event with who may see it: None for everyone in the organization.
        self.log: dict[str, list[tuple[int, HubEvent, frozenset[str] | None]]] = {}
        # The newest event of each organization no longer kept.
        self.dropped: dict[str, int] = {}
        self.seq = 0
        self._changed: asyncio.Condition | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    # -- helpers ---------------------------------------------------------------------------------

    def _error(self, status: int, code: str, message: str) -> Exception:
        from plural.fake_hub.app import FakeHubError

        return FakeHubError(status, code, message)

    def _now(self) -> datetime:
        return self.hub.clock()

    def _orgs_of(self, account: str) -> list[str]:
        return [org for (org, who) in self.hub.members if who == account]

    def _condition(self) -> asyncio.Condition:
        # One per event loop: a test client may run each request on a loop of its own.
        loop = asyncio.get_running_loop()
        if self._changed is None or self._loop is not loop:
            self._changed = asyncio.Condition()
            self._loop = loop
        return self._changed

    def _emit(
        self, organization_id: str, event: HubEvent, only: frozenset[str] | None = None
    ) -> None:
        self.seq += 1
        kept = self.log.setdefault(organization_id, [])
        kept.append((self.seq, event, only))
        if len(kept) > KEEP:
            self.dropped[organization_id] = kept[-KEEP - 1][0]
            del kept[:-KEEP]
        changed, loop = self._changed, self._loop
        if changed is None or loop is None or loop.is_closed():
            return

        async def wake() -> None:
            async with changed:
                changed.notify_all()

        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            loop.create_task(wake())
        else:
            asyncio.run_coroutine_threadsafe(wake(), loop)

    def _presence(self, account: str, viewer: str | None) -> Presence:
        chosen = self.chosen.get(account, Presence.ONLINE)
        if account == viewer and chosen == Presence.INVISIBLE:
            return Presence.INVISIBLE
        seen = self.seen.get(account)
        if seen is None or self._now() - seen > SEEN_FOR or chosen == Presence.INVISIBLE:
            return Presence.OFFLINE
        return chosen

    def profile(self, account: str, name: str | None = None, viewer: str | None = None) -> Profile:
        found = self.profiles.get(account)
        if found is None:
            found = Profile(
                account_id=account, display_name=name or account, updated_at=self._now()
            )
            self.profiles[account] = found
        status = found.custom_status
        if (
            status is not None
            and status.expires_at is not None
            and status.expires_at <= self._now()
        ):
            found = found.model_copy(update={"custom_status": None})
            self.profiles[account] = found
        return found.model_copy(update={"presence": self._presence(account, viewer)})

    def _announce(self, account: str) -> None:
        """Tell every organization of `account` how they look now, if that changed."""
        shown = self._presence(account, None)
        if self.shown.get(account) == shown:
            return
        self.shown[account] = shown
        for organization_id in self._orgs_of(account):
            self._emit(organization_id, ProfileEvent(profile=self.profile(account)))

    def _sweep(self) -> None:
        """Announce the people whose app went quiet."""
        for account, shown in list(self.shown.items()):
            if shown != Presence.OFFLINE and self._presence(account, None) == Presence.OFFLINE:
                self._announce(account)

    def _touch(self, account: str) -> None:
        self.seen[account] = self._now()
        self._announce(account)

    def _channel(self, channel_id: str, account: str) -> tuple[Channel, OrgMember]:
        """A channel, or a conversation read as one by its members. To anyone else a
        conversation does not exist."""
        conversation = self.conversations.get(channel_id)
        if conversation is None:
            return self.hub._channel(channel_id, account)
        if account not in conversation.members:
            raise self._error(404, "not_found", "channel not found")
        member = self.hub._member(conversation.organization_id, account)
        shown = Channel(
            id=conversation.id,
            organization_id=conversation.organization_id,
            name=conversation.title or "direct",
            created_by=conversation.created_by,
            created_at=conversation.created_at,
        )
        return shown, member

    def _audience(self, channel_id: str) -> frozenset[str] | None:
        conversation = self.conversations.get(channel_id)
        return None if conversation is None else frozenset(conversation.members)

    def _say(self, channel: Channel, event: HubEvent) -> None:
        """An event of a chat: to the organization, or to a conversation's members only."""
        self._emit(channel.organization_id, event, self._audience(channel.id))

    def _open_channel(self, channel_id: str, account: str) -> tuple[Channel, OrgMember]:
        channel, member = self._channel(channel_id, account)
        if channel.archived_at is not None:
            raise self._error(409, "channel_archived", "an archived channel is read-only")
        return channel, member

    def _topic(self, topic_id: str, account: str) -> tuple[Topic, Channel, OrgMember]:
        topic = self.topics.get(topic_id)
        if topic is None:
            raise self._error(404, "not_found", "topic not found")
        channel, member = self._channel(topic.channel_id, account)
        return topic, channel, member

    def _message(self, message_id: str, account: str) -> tuple[ChatMessage, Channel, OrgMember]:
        message = self.messages.get(message_id)
        if message is None:
            raise self._error(404, "not_found", "message not found")
        channel, member = self._channel(message.channel_id, account)
        return message, channel, member

    def _mentions(self, organization_id: str, accounts: tuple[str, ...]) -> tuple[str, ...]:
        return tuple(dict.fromkeys(a for a in accounts if (organization_id, a) in self.hub.members))

    def _post(
        self,
        channel: Channel,
        topic: Topic | None,
        account: str,
        asked: MessageCreate,
        *,
        grounds: tuple[Ground, ...] = (),
    ) -> ChatMessage:
        thread = self.threads.setdefault((channel.id, topic.id if topic else None), [])
        if asked.reply_to is not None and asked.reply_to not in thread:
            raise self._error(422, "bad_reply", "that message is not in this chat")
        files: list[Attachment] = []
        for attachment_id in dict.fromkeys(asked.attachments):
            found = self.files.get(attachment_id)
            if found is None or found[0].channel_id != channel.id or found[2] != account:
                raise self._error(422, "bad_attachment", "attach what you uploaded to this channel")
            if attachment_id in self.sent_files:
                raise self._error(409, "attachment_sent", "that attachment is in a message already")
            files.append(found[0])
        self.sent_files.update(item.id for item in files)
        message = ChatMessage(
            id=self.hub._id("msg"),
            attachments=tuple(files),
            channel_id=channel.id,
            topic_id=topic.id if topic else None,
            author_account_id=account,
            body=asked.body,
            reply_to=asked.reply_to,
            mentions=(
                *(
                    a
                    for a in self._mentions(channel.organization_id, asked.mentions)
                    if (audience := self._audience(channel.id)) is None or a in audience
                ),
                # Plural answers wherever it is mentioned (ADR 0033).
                *((PLURAL_ACCOUNT,) if PLURAL_ACCOUNT in asked.mentions else ()),
            ),
            grounds=grounds,
            created_at=self._now(),
        )
        self.messages[message.id] = message
        thread.append(message.id)
        self._say(channel, MessageEvent(message=message))
        conversation = self.conversations.get(channel.id)
        if conversation is not None:
            conversation = conversation.model_copy(update={"last_message_at": message.created_at})
            self.conversations[conversation.id] = conversation
            self._say(channel, ConversationEvent(conversation=conversation))
        if topic is not None:
            topic = topic.model_copy(
                update={
                    "message_count": topic.message_count + 1,
                    "last_message_at": message.created_at,
                }
            )
            self.topics[topic.id] = topic
            self._say(channel, TopicEvent(topic=topic))
        if account != PLURAL_ACCOUNT:
            if PLURAL_ACCOUNT in message.mentions:
                self.hub.assistant.mentioned(channel, topic, message)
            else:
                self.hub.assistant.replied(message)
        return message

    def _page(self, request: Request, ids: list[str]) -> MessagePage:
        """The newest messages, or those before a page's oldest: named by what the app takes for
        an opaque word, as the real hub's is."""
        before, end = request.query_params.get("before"), len(ids)
        if before is not None:
            try:
                _, message_id = json.loads(b64decode(before))
                end = ids.index(message_id)
            except (ValueError, TypeError):
                raise self._error(400, "bad_page", "before is not valid") from None
        start = max(0, end - PAGE)
        items = tuple(self.messages[i] for i in ids[start:end])
        position = json.dumps([items[0].created_at.isoformat(), items[0].id]) if start else None
        return MessagePage(items=items, before=position and b64encode(position.encode()))

    # -- profiles and presence -------------------------------------------------------------------

    async def my_profile(self, request: Request) -> Response:
        account, name, _ = await self.hub._identity(request)
        return self.hub._json(self.profile(account, name, viewer=account))

    async def update_profile(self, request: Request) -> Response:
        account, name, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, ProfileUpdate)
        current = self.profile(account, name)
        changed = current.model_copy(
            update={**asked.model_dump(include=asked.model_fields_set), "updated_at": self._now()}
        )
        # Re-validate what was merged, as the real hub stores it.
        changed = Profile.model_validate(changed.model_dump())
        self.profiles[account] = changed
        for organization_id in self._orgs_of(account):
            self._emit(organization_id, ProfileEvent(profile=self.profile(account)))
        return self.hub._json(self.profile(account, viewer=account))

    async def set_presence(self, request: Request) -> Response:
        account, name, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, PresenceUpdate)
        self.profile(account, name)
        self.chosen[account] = Presence(asked.presence)
        self._touch(account)
        return self.hub._json(self.profile(account, viewer=account))

    async def org_profiles(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        self.hub._member(organization_id, account)
        self._sweep()
        items = tuple(
            self.profile(m.account_id, m.name, viewer=account)
            for m in self.hub._members(organization_id)
        )
        return self.hub._json(ProfilePage(items=items[:100]))

    async def org_profile(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        member = self.hub._member(organization_id, account)
        asked = await self.hub._body(request, OrgProfileUpdate)
        changed = member.model_copy(update=asked.model_dump(include=asked.model_fields_set))
        self.hub.members[(organization_id, account)] = changed
        self._emit(organization_id, MemberEvent(member=changed))
        return self.hub._json(changed)

    # -- attachments -----------------------------------------------------------------------------

    async def upload(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self._open_channel(str(request.path_params["channel"]), account)
        asked = await self.hub._body(request, AttachmentUpload)
        try:
            data = base64.b64decode(asked.data, validate=True)
        except (binascii.Error, ValueError):
            raise self._error(422, "bad_attachment", "data is not base64") from None
        if not 0 < len(data) <= ATTACHMENT_MAX_BYTES:
            raise self._error(413, "too_large", "an attachment holds at most 5 MB")
        attachment = Attachment(
            id=self.hub._id("att"),
            channel_id=channel.id,
            size=len(data),
            **asked.model_dump(exclude={"data"}),
        )
        now = self._now()
        unsent = [
            (name, at)
            for name, (_, _, by, at) in self.files.items()
            if by == account and not self.opened(name)
        ]
        for name, at in unsent:
            if at < now - UNSENT_KEPT:
                del self.files[name]
        if sum(name in self.files for name, _ in unsent) >= UNSENT_LIMIT:
            raise self._error(
                409, "too_many_unsent", "send or remove the attachments you uploaded first"
            )
        self.files[attachment.id] = (attachment, data, account, now)
        return self.hub._json(attachment, 201)

    def opened(self, attachment_id: str) -> bool:
        """Whether a message sent the file, a page shows it, a task has it or it is in the
        channel's files; until then it is its uploader's."""
        return (
            attachment_id in self.sent_files
            or self.hub.context.shows(attachment_id)
            or self.hub.tasks.holds(attachment_id)
            or self.hub.files.holds(attachment_id)
        )

    def release(self, files: Iterable[str]) -> None:
        """Forget what a deleted message, page or task had, except what another of them has."""
        for name in files:
            if not self.opened(name):
                self.files.pop(name, None)
                self.hub.files.forget(name)

    async def attachment(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        found = self.files.get(str(request.path_params["attachment"]))
        if found is None:
            raise self._error(404, "not_found", "attachment not found")
        self._channel(found[0].channel_id, account)
        if found[2] != account and not self.opened(found[0].id):
            raise self._error(404, "not_found", "attachment not found")
        if request.query_params.get("latest") == "1":
            found = self.files[self.hub.files.latest(found[0].id)]
        return self.hub._json(
            AttachmentData(
                id=found[0].id, mime=found[0].mime, data=base64.b64encode(found[1]).decode()
            )
        )

    # -- channel chat ----------------------------------------------------------------------------

    async def channel_messages(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self._channel(str(request.path_params["channel"]), account)
        return self.hub._json(self._page(request, self.threads.get((channel.id, None), [])))

    async def post_channel_message(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self._open_channel(str(request.path_params["channel"]), account)
        token, previous = await self.hub._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self.hub._body(request, MessageCreate)
        return self.hub._remember(token, self._post(channel, None, account, asked), 201)

    async def edit_message(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        message, channel, _ = self._message(str(request.path_params["message"]), account)
        if message.author_account_id != account:
            raise self._error(403, "forbidden", "only the author edits a message")
        if message.deleted_at is not None:
            raise self._error(409, "message_deleted", "that message was deleted")
        asked = await self.hub._body(request, MessageEdit)
        changed = message.model_copy(update={"body": asked.body, "edited_at": self._now()})
        self.messages[message.id] = changed
        self._say(channel, MessageEvent(message=changed))
        return self.hub._json(changed)

    async def delete_message(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        message, channel, member = self._message(str(request.path_params["message"]), account)
        if message.author_account_id != account and member.role not in (
            OrgRole.OWNER,
            OrgRole.ADMIN,
        ):
            raise self._error(403, "forbidden", "only the author or an admin deletes a message")
        if message.deleted_at is None:
            changed = message.model_copy(
                update={
                    "body": "",
                    "reactions": (),
                    "mentions": (),
                    "attachments": (),
                    "deleted_at": self._now(),
                }
            )
            self.messages[message.id] = changed
            self._unsend(message)
            self._say(channel, MessageEvent(message=changed))
        return Response(status_code=204)

    def _unsend(self, message: ChatMessage) -> None:
        names = [item.id for item in message.attachments]
        self.sent_files.difference_update(names)
        self.release(names)

    async def react(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        message, channel, _ = self._message(str(request.path_params["message"]), account)
        if message.deleted_at is not None:
            raise self._error(409, "message_deleted", "that message was deleted")
        asked = await self.hub._body(request, ReactionToggle)
        reactions = {r.emoji: list(r.accounts) for r in message.reactions}
        people = reactions.setdefault(asked.emoji, [])
        if asked.on and account not in people:
            if len(reactions) > 20:
                raise self._error(409, "reaction_limit", "a message takes 20 different reactions")
            people.append(account)
        if not asked.on and account in people:
            people.remove(account)
        changed = message.model_copy(
            update={
                "reactions": tuple(
                    Reaction(emoji=emoji, accounts=tuple(who))
                    for emoji, who in reactions.items()
                    if who
                )
            }
        )
        self.messages[message.id] = changed
        self._say(channel, MessageEvent(message=changed))
        return self.hub._json(changed)

    async def typing(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self._open_channel(str(request.path_params["channel"]), account)
        asked = await self.hub._body(request, Typing)
        if asked.topic_id is not None:
            topic, _, _ = self._topic(asked.topic_id, account)
            if topic.channel_id != channel.id:
                raise self._error(404, "not_found", "topic not found")
        self._say(
            channel,
            TypingEvent(
                account_id=account,
                channel_id=channel.id,
                topic_id=asked.topic_id,
                until=self._now() + TYPING_FOR,
            ),
        )
        return Response(status_code=204)

    # -- topics ----------------------------------------------------------------------------------

    async def list_topics(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self._channel(str(request.path_params["channel"]), account)
        found = [t for t in self.topics.values() if t.channel_id == channel.id]
        found.sort(key=lambda t: t.last_message_at or t.created_at, reverse=True)
        return self.hub._json(TopicPage(items=tuple(found[:100])))

    async def create_topic(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self._open_channel(str(request.path_params["channel"]), account)
        token, previous = await self.hub._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self.hub._body(request, TopicCreate)
        starter = None
        if asked.from_message is not None:
            starter = self.messages.get(asked.from_message)
            if starter is None or starter.channel_id != channel.id or starter.topic_id is not None:
                raise self._error(
                    422, "bad_starter", "start a topic from a message of this channel"
                )
            if starter.thread_id is not None:
                raise self._error(409, "topic_exists", "that message already has a topic")
        topic = Topic(
            id=self.hub._id("tp"),
            channel_id=channel.id,
            title=asked.title,
            created_by=account,
            starter_message_id=starter.id if starter else None,
            created_at=self._now(),
        )
        self.topics[topic.id] = topic
        self._say(channel, TopicEvent(topic=topic))
        if starter is not None:
            linked = starter.model_copy(update={"thread_id": topic.id})
            self.messages[starter.id] = linked
            self._say(channel, MessageEvent(message=linked))
        if asked.body is not None:
            self._post(channel, topic, account, MessageCreate(body=asked.body))
        return self.hub._remember(token, self.topics[topic.id], 201)

    async def update_topic(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        topic, channel, member = self._topic(str(request.path_params["topic"]), account)
        if topic.created_by != account and member.role not in (OrgRole.OWNER, OrgRole.ADMIN):
            raise self._error(403, "forbidden", "only who started a topic or an admin changes it")
        asked = await self.hub._body(request, TopicUpdate)
        update: dict[str, object] = {}
        if asked.title is not None:
            update["title"] = asked.title
        if asked.archived is not None:
            update["archived_at"] = self._now() if asked.archived else None
        changed = topic.model_copy(update=update)
        self.topics[topic.id] = changed
        self._say(channel, TopicEvent(topic=changed))
        return self.hub._json(changed)

    async def delete_topic(self, request: Request) -> Response:
        """A topic gone for good with its messages; the message it started from stays."""
        account, _, _ = await self.hub._identity(request)
        topic, channel, member = self._topic(str(request.path_params["topic"]), account)
        if topic.created_by != account and member.role not in (OrgRole.OWNER, OrgRole.ADMIN):
            raise self._error(403, "forbidden", "only who started a topic or an admin deletes it")
        for message_id in self.threads.pop((channel.id, topic.id), []):
            if (gone := self.messages.pop(message_id, None)) is not None:
                self._unsend(gone)
        del self.topics[topic.id]
        starter = self.messages.get(topic.starter_message_id or "")
        if starter is not None and starter.thread_id == topic.id:
            unlinked = starter.model_copy(update={"thread_id": None})
            self.messages[starter.id] = unlinked
            self._say(channel, MessageEvent(message=unlinked))
        self._say(channel, RemovedEvent(what="topic", id=topic.id, channel_id=channel.id))
        return Response(status_code=204)

    async def conversations_of(self, request: Request) -> Response:
        """This person's conversations in the organization, the latest first."""
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        self.hub._member(organization_id, account)
        mine = [
            c
            for c in self.conversations.values()
            if c.organization_id == organization_id and account in c.members
        ]
        mine.sort(key=lambda c: c.last_message_at or c.created_at, reverse=True)
        return self.hub._json(ConversationPage(items=tuple(mine[:200])))

    async def start_conversation(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        self.hub._member(organization_id, account)
        asked = await self.hub._body(request, ConversationCreate)
        members = tuple(sorted({account, *asked.members}))
        if len(members) < 2:
            raise self._error(422, "alone", "name someone else to write to")
        for who in members:
            if (organization_id, who) not in self.hub.members:
                raise self._error(404, "not_found", "member not found")
        if len(members) == 2:
            for known in self.conversations.values():
                if known.organization_id == organization_id and known.members == members:
                    return self.hub._json(known)
        conversation = Conversation(
            id=self.hub._id("dm"),
            organization_id=organization_id,
            members=members,
            title=(asked.title or "").strip() or None if len(members) > 2 else None,
            created_by=account,
            created_at=self._now(),
        )
        self.conversations[conversation.id] = conversation
        self._emit(
            organization_id, ConversationEvent(conversation=conversation), frozenset(members)
        )
        return self.hub._json(conversation, 201)

    def forget_organization(self, organization_id: str, channels: set[str]) -> None:
        dms = {c.id for c in self.conversations.values() if c.organization_id == organization_id}
        for dm in dms:
            del self.conversations[dm]
        channels = channels | dms
        for key in [key for key in self.threads if key[0] in channels]:
            for message_id in self.threads.pop(key):
                self.messages.pop(message_id, None)
        for topic in [t for t in self.topics.values() if t.channel_id in channels]:
            del self.topics[topic.id]
        self.log.pop(organization_id, None)

    async def topic_messages(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        topic, _, _ = self._topic(str(request.path_params["topic"]), account)
        return self.hub._json(
            self._page(request, self.threads.get((topic.channel_id, topic.id), []))
        )

    async def post_topic_message(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        topic, channel, _ = self._topic(str(request.path_params["topic"]), account)
        if channel.archived_at is not None or topic.archived_at is not None:
            raise self._error(409, "topic_archived", "an archived topic is read-only")
        token, previous = await self.hub._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self.hub._body(request, MessageCreate)
        return self.hub._remember(token, self._post(channel, topic, account, asked), 201)

    # -- the event stream ------------------------------------------------------------------------

    def _after(
        self, organization_id: str, after: int, account: str
    ) -> tuple[list[HubEvent], int, bool]:
        """What the account is told after `after`, and where to go on from. Like the real hub,
        each thing shows once, as it was at its last change, in the order of those changes; typing
        comes as it was sent."""
        kept = self.log.get(organization_id, [])
        if after < self.dropped.get(organization_id, 0):
            return [], self.seq, True
        found = [
            (seq, event)
            for seq, event, only in kept
            if seq > after and (only is None or account in only)
        ]
        cursor = found[EVENTS_PAGE - 1][0] if len(found) > EVENTS_PAGE else self.seq
        found = found[:EVENTS_PAGE]
        last = {_subject(event): index for index, (_, event) in enumerate(found)}
        items = [
            event
            for index, (_, event) in enumerate(found)
            if (subject := _subject(event)) is None or last[subject] == index
        ]
        return items, cursor, False

    async def events(self, request: Request) -> Response:
        """Long-poll: answers at once with what is new, or waits up to `wait` seconds for it."""
        account, name, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        self.hub._member(organization_id, account)
        self.profile(account, name)
        self._touch(account)
        self._sweep()
        raw = request.query_params.get("after")
        try:
            wait = min(WAIT_MAX_S, max(0.0, float(request.query_params.get("wait", "25"))))
        except ValueError:
            raise self._error(400, "bad_wait", "wait is not valid") from None
        if raw is None:
            return self.hub._json(HubEventPage(items=(), cursor=str(self.seq)))
        if not _CURSOR.fullmatch(raw):
            raise self._error(400, "bad_cursor", "after is not valid")
        after = int(raw)
        items, cursor, reset = self._after(organization_id, after, account)
        if not items and not reset and wait > 0:
            changed = self._condition()
            try:
                async with changed:
                    await asyncio.wait_for(
                        changed.wait_for(
                            lambda: bool(self._after(organization_id, after, account)[0])
                        ),
                        timeout=wait,
                    )
            except TimeoutError:
                pass
            # Asked again: the reader may have been removed while waiting.
            self.hub._member(organization_id, account)
            items, cursor, reset = self._after(organization_id, after, account)
        if reset:
            return self.hub._json(HubEventPage(items=(), cursor=str(cursor), reset=True))
        return self.hub._json(HubEventPage(items=tuple(items), cursor=str(cursor)))

    def channel_changed(self, channel: Channel) -> None:
        self._emit(channel.organization_id, ChannelEvent(channel=channel))

    def tell(self, organization_id: str, event: HubEvent, only: frozenset[str]) -> None:
        """An event only these accounts are told of."""
        self._emit(organization_id, event, only)

    def member_changed(self, member: OrgMember) -> None:
        self._emit(member.organization_id, MemberEvent(member=member))

    def routes(self) -> list[Route]:
        return [
            Route("/v1/me/profile", self.my_profile, methods=["GET"]),
            Route("/v1/me/profile", self.update_profile, methods=["PATCH"]),
            Route("/v1/me/presence", self.set_presence, methods=["PUT"]),
            Route("/v1/orgs/{organization}/profiles", self.org_profiles, methods=["GET"]),
            Route("/v1/orgs/{organization}/me/profile", self.org_profile, methods=["PATCH"]),
            Route("/v1/channels/{channel}/attachments", self.upload, methods=["POST"]),
            Route("/v1/attachments/{attachment}", self.attachment, methods=["GET"]),
            Route("/v1/orgs/{organization}/events", self.events, methods=["GET"]),
            Route("/v1/channels/{channel}/messages", self.channel_messages, methods=["GET"]),
            Route("/v1/channels/{channel}/messages", self.post_channel_message, methods=["POST"]),
            Route("/v1/channels/{channel}/typing", self.typing, methods=["POST"]),
            Route("/v1/channels/{channel}/topics", self.list_topics, methods=["GET"]),
            Route("/v1/channels/{channel}/topics", self.create_topic, methods=["POST"]),
            Route("/v1/topics/{topic}", self.update_topic, methods=["PATCH"]),
            Route("/v1/topics/{topic}", self.delete_topic, methods=["DELETE"]),
            Route("/v1/topics/{topic}/messages", self.topic_messages, methods=["GET"]),
            Route("/v1/topics/{topic}/messages", self.post_topic_message, methods=["POST"]),
            Route("/v1/messages/{message}", self.edit_message, methods=["PATCH"]),
            Route("/v1/messages/{message}", self.delete_message, methods=["DELETE"]),
            Route("/v1/messages/{message}/reactions", self.react, methods=["POST"]),
            Route("/v1/orgs/{organization}/conversations", self.conversations_of, methods=["GET"]),
            Route(
                "/v1/orgs/{organization}/conversations",
                self.start_conversation,
                methods=["POST"],
            ),
        ]
