from enum import StrEnum
from typing import Annotated, Final, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, JsonValue, model_validator

from plural.protocol.models import Model
from plural.protocol.remote import Key32

ResourceId = Annotated[str, Field(min_length=3, max_length=64, pattern=r"^[a-z]+_[A-Za-z0-9]+$")]
DisplayName = Annotated[str, Field(min_length=1, max_length=80)]
# A picture is sent as a `data:` URL; the hub keeps it on the CDN and answers with the link
# (`https://<cdn>/img/<random>.webp`), or with the `data:` URL itself when it has no CDN.
# Sending back a link the hub gave leaves the picture as it is.
_CDN_LINK = r"https://[a-z0-9.-]+/img/[A-Za-z0-9_-]{16,64}\.webp"
# A small raster picture, not SVG.
Logo = Annotated[
    str,
    Field(
        max_length=48_000,
        pattern=rf"^(data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={{0,2}}|{_CDN_LINK})$",
    ),
]
Cursor = Annotated[str, Field(min_length=1, max_length=512)]
# Where clients open a room (ADR 0025). The hub takes only addresses on its own relays.
RoomUrl = Annotated[str, Field(max_length=300, pattern=r"^wss?://[^\s?#]+$")]
HexColor = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
# A banner picture the app has already cut to 5:2, about 960 px wide.
BannerImage = Annotated[
    str,
    Field(
        max_length=400_000,
        pattern=rf"^(data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+|{_CDN_LINK})$",
    ),
]
# A small picture the app has already cut to a square: about 256 px, a few tens of kilobytes.
AvatarImage = Annotated[
    str,
    Field(
        max_length=200_000,
        pattern=rf"^(data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+|{_CDN_LINK})$",
    ),
]


class HubWrite(BaseModel):
    """A strict client-to-hub body: unknown fields must never change security semantics."""

    model_config = ConfigDict(frozen=True, extra="forbid")


class OrgPlan(StrEnum):
    TEAM_FREE = "team_free"
    TEAM_PRO = "team_pro"
    ENTERPRISE = "enterprise"


class OrgRole(StrEnum):
    OWNER = "owner"
    ADMIN = "admin"
    MEMBER = "member"


class InviteRole(StrEnum):
    ADMIN = "admin"
    MEMBER = "member"


class BillingRole(StrEnum):
    GUEST = "guest"
    CONTRIBUTOR = "contributor"


class SeatStatus(StrEnum):
    NONE = "none"
    INACTIVE = "inactive"
    ACTIVE = "active"


class RoomStatus(StrEnum):
    IDLE = "idle"
    RUNNING = "running"
    WAITING = "waiting"
    OFFLINE = "offline"
    ARCHIVED = "archived"


class OrgEntitlements(Model):
    contributor_limit: int | None = Field(default=None, ge=0)
    channel_limit: int | None = Field(default=None, ge=0)
    active_shared_room_limit: int | None = Field(default=None, ge=0)
    history_days: int | None = Field(default=None, ge=1)
    full_storage: bool = False


class Organization(Model):
    id: ResourceId
    name: DisplayName
    logo: Logo | None = None
    # What the organization is about, shown to members and to people invited in.
    description: str | None = Field(default=None, max_length=300)
    # The colour behind its name in the app, and of its logo when there is none.
    banner_color: HexColor = "#743ed8"
    banner_image: BannerImage | None = None
    plan: OrgPlan
    trial_started_at: AwareDatetime | None = None
    trial_ends_at: AwareDatetime | None = None
    entitlements: OrgEntitlements
    created_at: AwareDatetime


class OrgMember(Model):
    organization_id: ResourceId
    account_id: ResourceId
    name: DisplayName
    role: OrgRole
    billing_role: BillingRole
    seat_status: SeatStatus
    joined_at: AwareDatetime
    invite_id: ResourceId | None = None
    # How the person shows in this organization only, over their profile (ADR 0026).
    pronouns: str | None = Field(default=None, max_length=40)
    about: str | None = Field(default=None, max_length=190)
    avatar: AvatarImage | None = None
    # An owner or admin lets this person's agents write the channels' context without a person
    # taking each page in. The organization's own context still waits as proposed (ADR 0027).
    agent_writes_context: bool = False


class OrganizationView(Model):
    organization: Organization
    me: OrgMember


class BillingInterval(StrEnum):
    MONTH = "month"
    YEAR = "year"


class AccessSource(StrEnum):
    """Why an organization has the limits it has (ADR 0042)."""

    FREE = "free"
    TRIAL = "trial"
    SUBSCRIPTION = "subscription"
    # Given by Plural's own people, with no payment.
    GRANT = "grant"


class SubscriptionStatus(StrEnum):
    ACTIVE = "active"
    # The last payment failed; access goes on for a few days while it is tried again.
    PAST_DUE = "past_due"


class OrgSubscription(Model):
    status: SubscriptionStatus
    interval: BillingInterval
    # Places paid for. The hub keeps them equal to the number of contributors.
    units: int = Field(ge=1)
    current_period_end: AwareDatetime
    cancel_at_period_end: bool = False
    # Whether the person asking is the one who pays, which a new owner need not be: they alone
    # see the card and the invoices and can cancel. None from a hub that does not say.
    yours: bool | None = None


class OrgBilling(Model):
    """What an organization pays for, shown to its owner and admins."""

    # Whether this hub takes payments at all.
    available: bool
    source: AccessSource
    # When that access ends by itself; null when nothing ends it.
    until: AwareDatetime | None = None
    contributors: int = Field(ge=0)
    # The shared sessions the plan's limit counts, also those the person asking cannot see. None
    # from a hub that does not say.
    rooms: int | None = Field(default=None, ge=0)
    subscription: OrgSubscription | None = None


class CheckoutCreate(HubWrite):
    interval: BillingInterval


class BillingLink(Model):
    """A page of the payment provider, opened in a browser."""

    url: str = Field(pattern=r"^https://", max_length=4096)


class OrganizationCreate(HubWrite):
    name: DisplayName


class OrganizationUpdate(HubWrite):
    """Only the fields sent change; `logo`, `description` and `banner_image` clear with null."""

    name: DisplayName | None = None
    logo: Logo | None = None
    description: str | None = Field(default=None, max_length=300)
    banner_color: HexColor | None = None
    banner_image: BannerImage | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "OrganizationUpdate":
        if not self.model_fields_set:
            raise ValueError("name something to change")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("an organization keeps a name")
        if "banner_color" in self.model_fields_set and self.banner_color is None:
            raise ValueError("an organization keeps a banner colour")
        return self


class OrganizationPage(Model):
    items: tuple[OrganizationView, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class MemberUpdate(HubWrite):
    """What changes about a member. Making someone the owner transfers ownership."""

    role: OrgRole | None = None
    billing_role: BillingRole | None = None
    agent_writes_context: bool | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "MemberUpdate":
        if self.role is None and self.billing_role is None and self.agent_writes_context is None:
            raise ValueError("name a role, a billing role or agent_writes_context")
        return self


class OrgMemberPage(Model):
    items: tuple[OrgMember, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


# A repository by its remote, as `host/owner/name` in small letters, never by a folder (ADR 0057).
RepoId = Annotated[
    str,
    Field(
        max_length=300, pattern=r"^[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._~-]*[a-z0-9_~-][a-z0-9._~-]*)+$"
    ),
]
# A name git takes for a branch and no shell or option parser takes for something else.
BranchName = Annotated[
    str,
    Field(
        max_length=200,
        pattern=r"^[A-Za-z0-9_][A-Za-z0-9._+@#=-]*(/[A-Za-z0-9_][A-Za-z0-9._+@#=-]*)*$",
    ),
]


class ProjectRepo(Model):
    """A repository a channel's tasks are about, and the branch they are cut from."""

    id: RepoId
    # None: whatever the remote says is its main branch.
    base: BranchName | None = None


class Channel(Model):
    id: ResourceId
    organization_id: ResourceId
    name: DisplayName
    description: str | None = Field(default=None, max_length=500)
    # What the channel's tasks are for, and where their code is (ADR 0057).
    goal: str | None = Field(default=None, max_length=500)
    repos: tuple[ProjectRepo, ...] = ()
    created_by: ResourceId
    created_at: AwareDatetime
    archived_at: AwareDatetime | None = None


class ChannelCreate(HubWrite):
    name: DisplayName
    description: str | None = Field(default=None, max_length=500)


class ChannelUpdate(HubWrite):
    """Only the fields sent change; `description` and `goal` clear with null, `repos` with an
    empty list."""

    name: DisplayName | None = None
    description: str | None = Field(default=None, max_length=500)
    goal: str | None = Field(default=None, min_length=1, max_length=500)
    repos: tuple[ProjectRepo, ...] | None = Field(default=None, max_length=20)

    @model_validator(mode="after")
    def changes_something(self) -> "ChannelUpdate":
        if not self.model_fields_set:
            raise ValueError("name something to change")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("a channel keeps a name")
        if "repos" in self.model_fields_set:
            if self.repos is None:
                raise ValueError("send an empty list to clear the repositories")
            if len({repo.id for repo in self.repos}) != len(self.repos):
                raise ValueError("name each repository once")
        return self


class ChannelPage(Model):
    items: tuple[Channel, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class InviteSummary(Model):
    """An invite as it is listed: the secret code is shown only to whoever created it."""

    id: ResourceId
    organization_id: ResourceId
    role: InviteRole
    billing_role: BillingRole
    max_uses: int = Field(ge=1)
    uses: int = Field(ge=0)
    created_by: ResourceId
    created_at: AwareDatetime
    expires_at: AwareDatetime


class OrganizationInvite(InviteSummary):
    code: str = Field(min_length=16, max_length=128)


class InvitePage(Model):
    items: tuple[InviteSummary, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class InvitePreview(Model):
    """Where an invite leads, to see before signing in or accepting it. Reading it spends no use of
    the invite."""

    organization_id: ResourceId
    name: DisplayName
    logo: Logo | None = None
    description: str | None = Field(default=None, max_length=300)
    banner_color: HexColor = "#743ed8"
    expires_at: AwareDatetime
    # Already in it: accepting only opens it. False for whoever is not signed in.
    member: bool


class InviteCreate(HubWrite):
    role: InviteRole = InviteRole.MEMBER
    billing_role: BillingRole = BillingRole.GUEST
    max_uses: int = Field(default=1, ge=1, le=100)
    expires_in_days: int = Field(default=7, ge=1, le=30)


class InviteAccept(HubWrite):
    name: DisplayName


class RoomVisibility(StrEnum):
    """Who in the channel may join a shared room (plan stage 2). A private room is still listed,
    with its title, owner and status, but the hub gives a pass only to who the owner let in."""

    OPEN = "open"
    PRIVATE = "private"
    # Not even listed to anyone but its owner and who they let in: to the rest of the
    # organization, admins included, the room does not exist. Nobody can ask to join it.
    HIDDEN = "hidden"


class RoomEntry(StrEnum):
    """What the person reading a room may do with it: the hub fills this per reader."""

    OWNER = "owner"
    # Anyone in an open room, or one the owner let into a private one.
    ALLOWED = "allowed"
    # Asked to come into a private room, not answered yet.
    ASKED = "asked"
    NONE = "none"


class SharedRoom(Model):
    id: ResourceId
    channel_id: ResourceId
    owner_account_id: ResourceId
    host_machine: ResourceId
    title: str | None = Field(default=None, max_length=120)
    repo: str | None = Field(default=None, max_length=200)
    status: RoomStatus
    # None: the room cannot be joined from outside the host's computer.
    url: RoomUrl | None = None
    # The key the host proves before a client says who it is (ADR 0037): `host_machine` is made from
    # it. None: the host does not offer the sealed channel.
    host_key: Key32 | None = None
    # What the agent is doing or last said, in one line, for a preview in the channel's list.
    activity: str | None = Field(default=None, max_length=160)
    # How many people are in the room now, the host included.
    people: int = Field(default=0, ge=0)
    visibility: RoomVisibility = RoomVisibility.OPEN
    entry: RoomEntry = RoomEntry.ALLOWED
    # Who the owner let into a private room; told to the owner only, empty to everyone else.
    allowed: tuple[ResourceId, ...] = Field(default=(), max_length=200)
    created_at: AwareDatetime
    updated_at: AwareDatetime


class SharedRoomPublish(HubWrite):
    host_machine: ResourceId
    title: str | None = Field(default=None, max_length=120)
    repo: str | None = Field(default=None, max_length=200)
    status: RoomStatus
    url: RoomUrl | None = None
    activity: str | None = Field(default=None, max_length=160)
    people: int = Field(default=0, ge=0)
    # None keeps what the room had, so a host sharing again after a restart does not open it.
    visibility: RoomVisibility | None = None
    # The key of `host_machine`, from a host that offers the sealed channel. Left out, the room has
    # none: the host sharing it now does not offer the channel.
    host_key: Key32 | None = None


class SharedRoomUpdate(HubWrite):
    """A change to a room that is already shared; it never creates one.

    A host sends its heartbeat this way, so it cannot bring back a room that was made private.
    Only the fields sent change; `title`, `repo`, `url` and `activity` are cleared with `null`.
    `owner_account_id` hands the room over and is sent alone. `host_key` is kept until it is sent
    again, and goes when `host_machine` changes without it.
    """

    status: RoomStatus | None = None
    title: str | None = Field(default=None, max_length=120)
    repo: str | None = Field(default=None, max_length=200)
    host_machine: ResourceId | None = None
    owner_account_id: ResourceId | None = None
    url: RoomUrl | None = None
    activity: str | None = Field(default=None, max_length=160)
    people: int | None = Field(default=None, ge=0)
    visibility: RoomVisibility | None = None
    host_key: Key32 | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "SharedRoomUpdate":
        sent = self.model_fields_set
        if not sent:
            raise ValueError("name something to change")
        for field in (
            "status",
            "host_machine",
            "owner_account_id",
            "people",
            "visibility",
            "host_key",
        ):
            if field in sent and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be cleared")
        if "owner_account_id" in sent and len(sent) > 1:
            raise ValueError("handing a room over is its own change")
        return self


class SharedRoomPage(Model):
    items: tuple[SharedRoom, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class RoomPassRequest(HubWrite):
    """The device that wants into a room: the public key it will prove it holds."""

    key: Key32


class RoomPass(Model):
    room_pass: str = Field(min_length=1, max_length=2048)
    url: RoomUrl
    expires_at: AwareDatetime


class RoomPassClaims(Model):
    """What the hub signs with the accounts key to let one device into one room (ADR 0025).

    A pass must never be read as anything else signed by that key: it has `holder` where a
    computer certificate has `key`, and `aud` is not a ticket's audience. `aud` has no default,
    so nothing without it reads as a pass.
    """

    v: Literal[1] = 1
    aud: Literal["room"]
    room: ResourceId
    channel: ResourceId
    account: ResourceId
    name: DisplayName
    holder: Key32
    iat: AwareDatetime
    exp: AwareDatetime


class EntryStatus(StrEnum):
    PENDING = "pending"
    ALLOWED = "allowed"
    DECLINED = "declined"


class RoomEntryAsk(HubWrite):
    """A member asking the owner of a private room to let them in."""

    note: str | None = Field(default=None, max_length=300)


class RoomEntryRequest(Model):
    id: ResourceId
    room_id: ResourceId
    channel_id: ResourceId
    room_title: str | None = Field(default=None, max_length=120)
    account_id: ResourceId
    name: DisplayName
    note: str | None = Field(default=None, max_length=300)
    status: EntryStatus
    created_at: AwareDatetime
    decided_at: AwareDatetime | None = None


class RoomEntryRequestPage(Model):
    items: tuple[RoomEntryRequest, ...] = Field(max_length=200)


class RoomAccessRequest(HubWrite):
    """A host asking which of the people it let in may still be in its room."""

    accounts: tuple[ResourceId, ...] = Field(min_length=1, max_length=100)


class RoomAccess(Model):
    accounts: tuple[ResourceId, ...] = Field(max_length=100)


class InboxKind(StrEnum):
    MESSAGE = "message"
    ASK = "ask"
    TASK = "task"
    REVIEW = "review"
    # Hand over work in progress (the branch, what is done and what is left) so the sender goes on.
    HANDOFF = "handoff"


class InboxState(StrEnum):
    NEW = "new"
    SEEN = "seen"
    SNOOZED = "snoozed"
    ACCEPTED = "accepted"
    ANSWERED = "answered"
    DECLINED = "declined"
    DONE = "done"
    WITHDRAWN = "withdrawn"


class InboxVerb(StrEnum):
    """What a person does with an item (ADR 0026). Only the addressee acts, except `withdraw`."""

    SEEN = "seen"
    SNOOZE = "snooze"
    ACCEPT = "accept"
    ANSWER = "answer"
    DECLINE = "decline"
    PASS_ON = "pass_on"
    DONE = "done"
    WITHDRAW = "withdraw"


InboxText = Annotated[str, Field(min_length=1, max_length=8_000)]
QuoteText = Annotated[str, Field(min_length=1, max_length=4_000)]


class RoomRef(Model):
    """A shared room of the sender. A private room cannot be named, only quoted."""

    type: Literal["room"] = "room"
    channel_id: ResourceId
    room_id: ResourceId


class BranchRef(Model):
    type: Literal["branch"] = "branch"
    repo: str = Field(min_length=1, max_length=200)
    branch: str = Field(min_length=1, max_length=200)


class CardRef(Model):
    """The card of a shared room as it was when the item was sent (ADR 0021)."""

    type: Literal["card"] = "card"
    room_id: ResourceId
    text: QuoteText


class QuoteRef(Model):
    """A piece the sender picked by hand. The host redacts secrets before it is sent."""

    type: Literal["quote"] = "quote"
    text: QuoteText
    source: str | None = Field(default=None, max_length=200)


InboxAttachment = Annotated[RoomRef | BranchRef | CardRef | QuoteRef, Field(discriminator="type")]


class InboxItem(Model):
    id: ResourceId
    organization_id: ResourceId
    from_account: ResourceId
    from_room: ResourceId | None = None
    to_account: ResourceId
    to_room: ResourceId | None = None
    kind: InboxKind
    text: InboxText
    attachments: tuple[InboxAttachment, ...] = Field(default=(), max_length=8)
    state: InboxState
    snoozed_until: AwareDatetime | None = None
    # What the addressee answered, or the reason they declined.
    result: InboxText | None = None
    # The item this one answers: set on what the hub tells a sender back, to find the reply.
    reply_to: ResourceId | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime


class InboxItemCreate(HubWrite):
    """The sender is whoever signed the request: it is never taken from the body."""

    organization_id: ResourceId
    to_account: ResourceId
    to_room: ResourceId | None = None
    from_room: ResourceId | None = None
    kind: InboxKind
    text: InboxText
    attachments: tuple[InboxAttachment, ...] = Field(default=(), max_length=8)


class InboxAction(HubWrite):
    verb: InboxVerb
    # `answer`: the reply. `decline`: the reason, optional. `done`: the outcome, optional.
    text: InboxText | None = None
    snooze_until: AwareDatetime | None = None
    pass_to_account: ResourceId | None = None

    @model_validator(mode="after")
    def fits_the_verb(self) -> "InboxAction":
        wanted = {
            InboxVerb.SNOOZE: "snooze_until",
            InboxVerb.ANSWER: "text",
            InboxVerb.PASS_ON: "pass_to_account",
        }.get(self.verb)
        if wanted is not None and getattr(self, wanted) is None:
            raise ValueError(f"{self.verb.value} needs {wanted}")
        allowed = {"verb"}
        if wanted is not None:
            allowed.add(wanted)
        if self.verb in (InboxVerb.DECLINE, InboxVerb.DONE, InboxVerb.ANSWER, InboxVerb.PASS_ON):
            allowed.add("text")
        stray = {
            name
            for name in self.model_fields_set
            if name not in allowed and getattr(self, name) is not None
        }
        if stray:
            raise ValueError(f"{self.verb.value} does not take {', '.join(sorted(stray))}")
        return self


class InboxPage(Model):
    items: tuple[InboxItem, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class TaskState(StrEnum):
    """Where a task of a channel is (ADR 0057)."""

    # Written by an agent on its own; waits for a person to open it.
    PROPOSED = "proposed"
    OPEN = "open"
    TAKEN = "taken"
    REVIEW = "review"
    DONE = "done"
    DROPPED = "dropped"


class TaskShelf(StrEnum):
    """Whether a task that nobody has taken is among the few to do next, or put by."""

    NOW = "now"
    LATER = "later"


class TaskVerb(StrEnum):
    """What a person does with a task. Every one is a person's own act: none happens by a rule."""

    OPEN = "open"
    OFFER = "offer"
    DECLINE = "decline"
    TAKE = "take"
    GIVE_BACK = "give_back"
    REVIEW = "review"
    # Who took it asks a colleague to look at the work, and the colleague says that they did.
    ASK_REVIEW = "ask_review"
    REVIEWED = "reviewed"
    # Back to work after a review.
    RESUME = "resume"
    # Who took it hands it to a colleague, or to whoever takes it first, and until then may keep it.
    HAND_OVER = "hand_over"
    KEEP = "keep"
    # An admin takes it from somebody who is away.
    TAKE_OVER = "take_over"
    # No session came of taking it: whoever had it before has it again.
    UNTAKE = "untake"
    DONE = "done"
    DROP = "drop"
    REOPEN = "reopen"
    MOVE = "move"
    ARCHIVE = "archive"
    RESTORE = "restore"


TaskTitle = Annotated[str, Field(min_length=1, max_length=200, pattern=r"\S")]
TaskText = Annotated[str, Field(max_length=8_000)]
PullRequestUrl = Annotated[str, Field(max_length=500, pattern=r"^https://[^\s]+$")]
TASK_AFTER_MAX = 8
# How many files a task holds.
TASK_FILES_MAX = 10
# A task nobody took and nobody touched for this long leaves the list for the archive.
TASK_ARCHIVE_DAYS = 30
# How long, and how many, tasks something happened to are news.
TASK_NEWS_DAYS = 7
TASK_NEWS_MAX = 20


class TeamTaskFile(Model):
    """A file on a task: a picture, a log, or something an agent made. It is data for whoever takes
    the task and for their agent, never a part of the text they adopt."""

    file: "Attachment"
    added_by: ResourceId
    # "agent" when an agent made it, also when a person asked for it and sent it.
    made_by: Literal["person", "agent"] = "person"
    added_at: AwareDatetime


class TeamTaskFileAdd(HubWrite):
    """A file the sender uploaded to the task's channel and put nowhere yet."""

    id: ResourceId
    made_by: Literal["person", "agent"] = "person"


class TaskTrigger(Model):
    """What happened on GitHub that a task was suggested for (ADR 0061)."""

    # A check that failed on the branch tasks are cut from, or a new issue.
    kind: Literal["check", "issue"]
    # Where it is on GitHub.
    url: PullRequestUrl
    # The check's name, or the issue's number as "#128".
    label: str = Field(min_length=1, max_length=200)
    # Who wrote the issue there, and whether they are somebody from outside the repository's team:
    # then its words are not in the task, only the title and the link.
    by: str | None = Field(default=None, max_length=100)
    outside: bool = False


class TaskHandoff(Model):
    """The work on a task handed to a colleague (ADR 0063). Until it is taken the task stays with
    who hands it over. The note is their words and their agent's: data for the next one's agent,
    never a part of the text that is adopted."""

    by: ResourceId
    # To nobody named: the first who takes it has it.
    to: ResourceId | None = None
    note: TaskText = ""
    # How many files the work changes, as far as was said.
    files: int | None = Field(default=None, ge=0)
    at: AwareDatetime
    # Not taken yet. Afterwards the note stays for as long as that person has the task.
    waits: bool


class TeamTask(Model):
    """A piece of a channel's work. Every member of the organization reads it. Taking it makes
    its text the taker's own prompt, so `text_version` says which text that was."""

    id: ResourceId
    organization_id: ResourceId
    channel_id: ResourceId
    # Counted in the organization, for people and for the name of the branch.
    number: int = Field(ge=1)
    title: TaskTitle
    text: TaskText = ""
    # Goes up with every change of the title, the text or the repository.
    text_version: int = Field(ge=1)
    repo: RepoId | None = None
    state: TaskState
    shelf: TaskShelf
    created_by: ResourceId
    # Who wrote the words: "agent" also when a person asked for them and sent them.
    written_by: Literal["person", "agent"] = "person"
    # The assistant outside Plural its author added it from (Claude, ChatGPT), as the app calls
    # itself. The hub says it; nobody who creates a task can.
    via: str | None = Field(default=None, max_length=60)
    text_by: ResourceId
    offered_to: ResourceId | None = None
    offered_by: ResourceId | None = None
    taken_by: ResourceId | None = None
    # Whom the taker asked to look at the work, until they did or the task leaves review.
    reviewer: ResourceId | None = None
    # What was last done with it, by whom and when. Editing it or linking the work is none of these.
    last_verb: TaskVerb | None = None
    last_by: ResourceId | None = None
    last_at: AwareDatetime | None = None
    # Who had it until then, when that took it from them.
    last_from: ResourceId | None = None
    handoff: TaskHandoff | None = None
    # Tasks that come before this one, and which of them are not done yet.
    after: tuple[ResourceId, ...] = ()
    waits_for: tuple[ResourceId, ...] = ()
    # In the order they were added. They change without a new `text_version`.
    files: tuple[TeamTaskFile, ...] = Field(default=(), max_length=TASK_FILES_MAX)
    # The taker's session, only while colleagues may see it.
    room_id: ResourceId | None = None
    branch: BranchName | None = None
    pull_request: PullRequestUrl | None = None
    # Set when an event suggested it: then no person asked for it, and `created_by` is who watches.
    trigger: TaskTrigger | None = None
    archived_at: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_by: ResourceId
    updated_at: AwareDatetime


class TeamTaskCreate(HubWrite):
    """A new task. It is put by for later unless it is offered to somebody or `shelf` says now."""

    title: TaskTitle
    text: TaskText = ""
    repo: RepoId | None = None
    written_by: Literal["person", "agent"] = "person"
    # An agent's own idea, which no person has seen: it waits in "proposed".
    proposed: bool = False
    shelf: TaskShelf | None = None
    offer_to: ResourceId | None = None
    after: tuple[ResourceId, ...] = Field(default=(), max_length=TASK_AFTER_MAX)
    files: tuple[TeamTaskFileAdd, ...] = Field(default=(), max_length=TASK_FILES_MAX)

    @model_validator(mode="after")
    def offers_only_what_is_open(self) -> "TeamTaskCreate":
        if self.proposed and self.offer_to is not None:
            raise ValueError("a proposed task is opened before it is offered")
        if self.proposed and self.written_by != "agent":
            raise ValueError("a person's own task is open at once")
        return self


class TeamTaskUpdate(HubWrite):
    """Only the fields sent change; `repo` clears with null. `text_version` is the version that
    was edited: when somebody changed the text meanwhile, the hub refuses."""

    text_version: int = Field(ge=1)
    title: TaskTitle | None = None
    text: TaskText | None = None
    repo: RepoId | None = None
    after: tuple[ResourceId, ...] | None = Field(default=None, max_length=TASK_AFTER_MAX)

    @model_validator(mode="after")
    def changes_something(self) -> "TeamTaskUpdate":
        sent = self.model_fields_set - {"text_version"}
        if not sent:
            raise ValueError("name something to change")
        for field in sent - {"repo"}:
            if getattr(self, field) is None:
                raise ValueError(f"{field} cannot be cleared with null")
        return self


class TeamTaskLinks(HubWrite):
    """Where the work on a task is, said by who took it. Only the fields sent change; each clears
    with null."""

    room_id: ResourceId | None = None
    branch: BranchName | None = None
    pull_request: PullRequestUrl | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "TeamTaskLinks":
        if not self.model_fields_set:
            raise ValueError("name something to change")
        return self


class TeamTaskAction(HubWrite):
    verb: TaskVerb
    # `take`, `take_over`: the version of the text the person read.
    text_version: int | None = Field(default=None, ge=1)
    # `offer`: to whom; null takes the offer back. `ask_review`: whom; null asks nobody any more.
    # `hand_over`: to whom; null is whoever takes it first.
    to_account: ResourceId | None = None
    # `move`: where to.
    shelf: TaskShelf | None = None
    # `hand_over`: what is done and what is left, and how many files the work changes.
    note: TaskText | None = None
    files: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def fits_the_verb(self) -> "TeamTaskAction":
        wanted = {
            TaskVerb.TAKE: "text_version",
            TaskVerb.TAKE_OVER: "text_version",
            TaskVerb.OFFER: "to_account",
            TaskVerb.HAND_OVER: "to_account",
            TaskVerb.ASK_REVIEW: "to_account",
            TaskVerb.MOVE: "shelf",
        }.get(self.verb)
        sent = self.model_fields_set - {"verb"}
        if wanted is not None and wanted not in sent:
            raise ValueError(f"{self.verb.value} needs {wanted}")
        clears = self.verb in (TaskVerb.OFFER, TaskVerb.ASK_REVIEW, TaskVerb.HAND_OVER)
        if not clears and wanted is not None and getattr(self, wanted) is None:
            raise ValueError(f"{self.verb.value} needs {wanted}")
        also = {"note", "files"} if self.verb == TaskVerb.HAND_OVER else set[str]()
        if stray := sent - {wanted} - also:
            raise ValueError(f"{self.verb.value} does not take {', '.join(sorted(stray))}")
        return self


class TeamTaskCounts(Model):
    """How many tasks of a channel each list holds."""

    now: int = Field(ge=0)
    later: int = Field(ge=0)
    done: int = Field(ge=0)
    archived: int = Field(ge=0)
    # Offered to the reader, or work they were asked to look at: the only number worth a badge.
    waiting_for_me: int = Field(ge=0)


class TeamTaskPage(Model):
    """Newest first. `counts` are of the whole channel, whatever was asked for."""

    items: tuple[TeamTask, ...] = Field(max_length=100)
    counts: TeamTaskCounts
    next_cursor: Cursor | None = None


class TeamTaskInbox(Model):
    """What a person's inbox shows of tasks, in every organization of theirs, the latest first.
    These are the tasks themselves: one that somebody else took is not offered here any more."""

    # Offered or handed over to the reader and not answered yet.
    offered: tuple[TeamTask, ...] = Field(max_length=100)
    # Work the reader was asked to look at.
    reviews: tuple[TeamTask, ...] = Field(max_length=100)
    # Tasks the reader wrote or took that something happened to lately: `last_verb` says what.
    news: tuple[TeamTask, ...] = Field(max_length=TASK_NEWS_MAX)


StoryStep = Annotated[str, Field(min_length=1, max_length=60)]
# What a piece of a change is by its own lines, as the apps work it out (ADR 0060).
PieceKey = Annotated[str, Field(pattern=r"^[0-9a-z.]{1,40}$")]


class TaskStoryChapter(HubWrite):
    title: str = Field(min_length=1, max_length=120)
    # For the table of contents.
    line: str = Field(default="", max_length=240)
    text: str = Field(default="", max_length=2_000)
    pieces: tuple[PieceKey, ...] = Field(min_length=1, max_length=100)


class TaskStory(HubWrite):
    """The work on a task told in chapters by the agent that did it (ADR 0060). It holds words and
    names of pieces, no code: the reader's app lays it over the branch, and shows what no chapter
    names. Only who took the task puts it; every member of the organization reads it."""

    title: str = Field(min_length=1, max_length=200)
    text: str = Field(default="", max_length=2_000)
    before: tuple[StoryStep, ...] = Field(default=(), max_length=6)
    after: tuple[StoryStep, ...] = Field(default=(), max_length=6)
    chapters: tuple[TaskStoryChapter, ...] = Field(min_length=1, max_length=8)


WatchedRepo = Annotated[
    str, Field(max_length=300, pattern=r"^github\.com/[a-z0-9][a-z0-9-]*/[a-z0-9._-]*[a-z0-9_-]$")
]
IssueLabel = Annotated[str, Field(min_length=1, max_length=50, pattern=r"\S")]


class TaskWatchPut(HubWrite):
    """Which events of one of the channel's repositories suggest tasks in it. One per repository:
    sent again it replaces what was asked before."""

    repo: WatchedRepo
    checks: bool = False
    issues: bool = False
    # Only issues with this label; none: every new one.
    label: IssueLabel | None = None
    # What the suggested tasks are written in.
    language: Literal["en", "ru", "kk", "zh"] = "en"

    @model_validator(mode="after")
    def watches_something(self) -> "TaskWatchPut":
        if not self.checks and not self.issues:
            raise ValueError("name an event, or delete the watch")
        if self.label is not None and not self.issues:
            raise ValueError("a label is of issues")
        return self


class TaskWatch(Model):
    id: ResourceId
    channel_id: ResourceId
    repo: WatchedRepo
    checks: bool
    issues: bool
    label: IssueLabel | None = None
    language: Literal["en", "ru", "kk", "zh"] = "en"
    created_by: ResourceId
    created_at: AwareDatetime
    # When GitHub last sent something; none: it is not connected yet.
    heard_at: AwareDatetime | None = None


class TaskWatchPage(Model):
    items: tuple[TaskWatch, ...] = Field(max_length=100)


class TaskWatchHook(Model):
    """What GitHub is told: where to send events, and the secret it signs them with. Shown only to
    who sets a watch up."""

    url: str = Field(min_length=1, max_length=500)
    secret: str = Field(min_length=16, max_length=128)
    events: tuple[str, ...] = Field(max_length=10)


class TaskWatchSaved(Model):
    watch: TaskWatch
    hook: TaskWatchHook


class HubProblemDetail(Model):
    code: str = Field(min_length=1, max_length=80)
    message: str = Field(min_length=1, max_length=500)


class HubProblem(Model):
    error: HubProblemDetail


# Profiles, presence, channel chat and topics (ADR 0026). A person has one profile across Plural;
# the name they go by inside an organization is their membership's `name`.

# Two colours a profile card is painted with, top to bottom.
Theme = Annotated[tuple[HexColor, ...], Field(min_length=2, max_length=2)]
Emoji = Annotated[str, Field(min_length=1, max_length=32)]
MessageBody = Annotated[str, Field(min_length=1, max_length=4000)]
TopicTitle = Annotated[str, Field(min_length=1, max_length=100)]


class Presence(StrEnum):
    ONLINE = "online"
    IDLE = "idle"
    DND = "dnd"
    # Chosen by the person: they look offline to everyone else.
    INVISIBLE = "invisible"
    OFFLINE = "offline"


class CustomStatus(Model):
    text: str | None = Field(default=None, max_length=128)
    emoji: Emoji | None = None
    expires_at: AwareDatetime | None = None


class Profile(Model):
    """What colleagues see when they open someone's card."""

    account_id: ResourceId
    display_name: DisplayName
    avatar: AvatarImage | None = None
    # The colour of the card's banner and of the avatar when there is no picture.
    banner_color: HexColor = "#743ed8"
    banner_image: BannerImage | None = None
    # Two colours the card is painted with, top to bottom; none keeps the app's own.
    theme: Theme | None = None
    pronouns: str | None = Field(default=None, max_length=40)
    about: str | None = Field(default=None, max_length=190)
    # What others see: `invisible` reads as `offline` to everyone but the person.
    presence: Presence = Presence.OFFLINE
    custom_status: CustomStatus | None = None
    updated_at: AwareDatetime


class ProfileUpdate(HubWrite):
    """Only the fields sent change. `avatar`, `pronouns`, `about` and `custom_status` clear
    with null."""

    display_name: DisplayName | None = None
    avatar: AvatarImage | None = None
    banner_color: HexColor | None = None
    banner_image: BannerImage | None = None
    theme: Theme | None = None
    pronouns: str | None = Field(default=None, max_length=40)
    about: str | None = Field(default=None, max_length=190)
    custom_status: CustomStatus | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "ProfileUpdate":
        if not self.model_fields_set:
            raise ValueError("name something to change")
        if "display_name" in self.model_fields_set and self.display_name is None:
            raise ValueError("display_name cannot be cleared")
        return self


class PresenceUpdate(HubWrite):
    """The status a person picks. `online` and `idle` also follow whether their app is open."""

    presence: Literal["online", "idle", "dnd", "invisible"]


class OrgProfileUpdate(HubWrite):
    """How a person shows in one organization. Only the fields sent change; all but `name`
    clear with null, and then the profile's own shows."""

    name: DisplayName | None = None
    pronouns: str | None = Field(default=None, max_length=40)
    about: str | None = Field(default=None, max_length=190)
    avatar: AvatarImage | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "OrgProfileUpdate":
        if not self.model_fields_set:
            raise ValueError("name something to change")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("name cannot be cleared")
        return self


class ProfilePage(Model):
    items: tuple[Profile, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class Reaction(Model):
    emoji: Emoji
    accounts: tuple[ResourceId, ...] = Field(max_length=100)


AttachmentKind = Literal["image", "audio", "file"]
# What a single attachment may hold: 5 MB, so that it comes back under the app's reply limit.
ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024


class Attachment(Model):
    """A picture, a voice message or a file, uploaded to a channel and then sent in a message."""

    id: ResourceId
    channel_id: ResourceId
    kind: AttachmentKind
    name: str = Field(min_length=1, max_length=200)
    mime: str = Field(min_length=3, max_length=100, pattern=r"^[a-z]+/[A-Za-z0-9.+-]+$")
    size: int = Field(ge=1, le=ATTACHMENT_MAX_BYTES)
    width: int | None = Field(default=None, ge=1, le=20_000)
    height: int | None = Field(default=None, ge=1, le=20_000)
    # A voice message: its length and its loudness, 0 to 100, in up to 64 steps.
    duration_s: float | None = Field(default=None, ge=0, le=1800)
    waveform: tuple[int, ...] | None = Field(default=None, max_length=64)


class AttachmentUpload(HubWrite):
    kind: AttachmentKind
    name: str = Field(min_length=1, max_length=200)
    mime: str = Field(min_length=3, max_length=100, pattern=r"^[a-z]+/[A-Za-z0-9.+-]+$")
    # Base64 of the bytes.
    data: str = Field(min_length=4, max_length=(ATTACHMENT_MAX_BYTES * 4) // 3 + 4)
    width: int | None = Field(default=None, ge=1, le=20_000)
    height: int | None = Field(default=None, ge=1, le=20_000)
    duration_s: float | None = Field(default=None, ge=0, le=1800)
    waveform: tuple[Annotated[int, Field(ge=0, le=100)], ...] | None = Field(
        default=None, max_length=64
    )


class AttachmentData(Model):
    """An attachment's bytes, for the app to show."""

    id: ResourceId
    mime: str
    data: str


# -- Files of a channel (ADR 0062) -----------------------------------------------------------------

# How many versions a file keeps and how many notes it holds.
FILE_VERSIONS_MAX = 100
FILE_NOTES_MAX = 200


class FileSource(Model):
    """Where a file came from: a message, a task, a page of the context, a session colleagues may
    see, or somebody who added it to the list."""

    kind: Literal["chat", "task", "page", "session", "added"]
    # The message, the task, the page or the session; none when it was just added.
    id: ResourceId | None = None
    title: str | None = Field(default=None, max_length=200)
    # The topic the message is in.
    topic_id: ResourceId | None = None


class ChannelFile(Model):
    """A file the whole channel opens. Its id is the id of the attachment it began with, and stays
    when a new version comes, so a link to it always leads to the latest."""

    id: ResourceId
    organization_id: ResourceId
    channel_id: ResourceId
    # The latest version.
    file: Attachment
    version: int = Field(ge=1)
    # "agent" when an agent made the latest version, also when a person asked for it and sent it.
    made_by: Literal["person", "agent"] = "person"
    source: FileSource
    created_by: ResourceId
    created_at: AwareDatetime
    updated_by: ResourceId
    updated_at: AwareDatetime
    open_notes: int = Field(default=0, ge=0)


class ChannelFilePage(Model):
    """The latest changed first."""

    items: tuple[ChannelFile, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class FileVersion(Model):
    number: int = Field(ge=1)
    file: Attachment
    made_by: Literal["person", "agent"] = "person"
    by: ResourceId
    at: AwareDatetime
    # The session it was made in, only while colleagues may see it.
    room_id: ResourceId | None = None


class NotePoint(Model):
    """A place in a picture, as parts of its width and height."""

    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class FileNote(Model):
    """What somebody says about a file, or about a place in it: the words quoted, or a point."""

    id: ResourceId
    # The version it was written on.
    version: int = Field(ge=1)
    body: str = Field(min_length=1, max_length=2_000)
    quote: str | None = Field(default=None, max_length=500)
    point: NotePoint | None = None
    author: ResourceId
    created_at: AwareDatetime
    resolved_at: AwareDatetime | None = None
    resolved_by: ResourceId | None = None
    # The version that answered it, when one did.
    resolved_in: int | None = Field(default=None, ge=1)


class ChannelFileDetail(Model):
    """A file with its versions, the latest first, and its notes, the oldest first."""

    file: ChannelFile
    versions: tuple[FileVersion, ...] = Field(max_length=FILE_VERSIONS_MAX)
    notes: tuple[FileNote, ...] = Field(max_length=FILE_NOTES_MAX)


class ChannelFileAdd(HubWrite):
    """An upload of the sender's to the channel, put nowhere yet."""

    attachment: ResourceId
    made_by: Literal["person", "agent"] = "person"
    # The sender's session it was made in; one the hub does not know in this channel is left out.
    room_id: ResourceId | None = None


class FileVersionAdd(ChannelFileAdd):
    """`base_version` is the version it was made from. The hub refuses it when somebody added
    another meanwhile, so nobody's version is passed over."""

    base_version: int = Field(ge=1)
    # The open notes it answers.
    resolves: tuple[ResourceId, ...] = Field(default=(), max_length=FILE_NOTES_MAX)


class FileNoteCreate(HubWrite):
    version: int = Field(ge=1)
    body: str = Field(min_length=1, max_length=2_000, pattern=r"\S")
    quote: str | None = Field(default=None, min_length=1, max_length=500)
    point: NotePoint | None = None


class FileNoteUpdate(HubWrite):
    resolved: bool


# Plural itself, as the author of its answers and as a name people mention (ADR 0033). Not a
# member of any organization: the app shows it with Plural's mark.
PLURAL_ACCOUNT: Final = "a_plural"


class GroundKind(StrEnum):
    MESSAGE = "message"
    CONTEXT = "context"
    CONNECTOR = "connector"
    ROOM = "room"
    PERSON = "person"


class Ground(Model):
    """What one of Plural's answers rests on: a message of the chat, a context page, a connector
    call, or a room or person it asked."""

    kind: GroundKind
    id: ResourceId | None = None
    label: str = Field(max_length=200)


class ChatMessage(Model):
    """One message in a channel's chat, or in one of its topics (`topic_id`)."""

    id: ResourceId
    channel_id: ResourceId
    topic_id: ResourceId | None = None
    author_account_id: ResourceId
    # Empty once deleted; the message stays so replies keep their place.
    body: str = Field(max_length=4000)
    reply_to: ResourceId | None = None
    mentions: tuple[ResourceId, ...] = Field(default=(), max_length=50)
    reactions: tuple[Reaction, ...] = Field(default=(), max_length=20)
    attachments: tuple[Attachment, ...] = Field(default=(), max_length=10)
    # The topic started from this message, shown under it in the channel.
    thread_id: ResourceId | None = None
    # On Plural's answers: what it rests on.
    grounds: tuple[Ground, ...] = Field(default=(), max_length=30)
    created_at: AwareDatetime
    edited_at: AwareDatetime | None = None
    deleted_at: AwareDatetime | None = None


class MessageCreate(HubWrite):
    """Text, attachments uploaded to the same channel, or both."""

    body: str = Field(default="", max_length=4000)
    reply_to: ResourceId | None = None
    mentions: tuple[ResourceId, ...] = Field(default=(), max_length=50)
    attachments: tuple[ResourceId, ...] = Field(default=(), max_length=10)

    @model_validator(mode="after")
    def says_something(self) -> "MessageCreate":
        if not self.body.strip() and not self.attachments:
            raise ValueError("a message needs text or an attachment")
        return self


class MessageEdit(HubWrite):
    body: MessageBody


class ReactionToggle(HubWrite):
    emoji: Emoji
    on: bool


class MessagePage(Model):
    """Oldest first. `before` asks for the page older than this one; null at the start."""

    items: tuple[ChatMessage, ...] = Field(max_length=100)
    before: Cursor | None = None


class Topic(Model):
    """A thread of a channel: its own chat with a title, started on its own or from a message."""

    id: ResourceId
    channel_id: ResourceId
    title: TopicTitle
    created_by: ResourceId
    # The channel message it was started from.
    starter_message_id: ResourceId | None = None
    message_count: int = Field(default=0, ge=0)
    last_message_at: AwareDatetime | None = None
    created_at: AwareDatetime
    archived_at: AwareDatetime | None = None


class TopicCreate(HubWrite):
    title: TopicTitle
    from_message: ResourceId | None = None
    # The first message in it, if any.
    body: MessageBody | None = None


class TopicUpdate(HubWrite):
    title: TopicTitle | None = None
    archived: bool | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "TopicUpdate":
        if not self.model_fields_set:
            raise ValueError("name something to change")
        return self


class TopicPage(Model):
    items: tuple[Topic, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


# -- Context (ADR 0027) ---------------------------------------------------------------------------

# What one page may hold, and how much of a scope's pinned pages an agent reads in whole.
CONTEXT_BODY_MAX = 50_000
CONTEXT_PINNED_MAX = 8_000
CONTEXT_SECTION_MAX = 400
# Edits by one person this close together make one version, so typing does not fill the history.
CONTEXT_VERSION_GAP_S = 600
ContextTitle = Annotated[str, Field(max_length=120)]
# One emoji, or a short run of them; an empty page icon is null.
ContextIcon = Annotated[str, Field(min_length=1, max_length=16)]


class ContextStatus(StrEnum):
    ACTIVE = "active"
    # Suggested, by a person or an agent, and waiting for somebody to take it in.
    PROPOSED = "proposed"
    ARCHIVED = "archived"


class ContextSource(Model):
    """Where a page came from, besides who wrote it: a message of the chat, or a room."""

    message_id: ResourceId | None = None
    room_id: ResourceId | None = None
    # Who wrote it there: "agent" when an agent in that room or chat suggested it.
    by: Literal["person", "agent"] = "person"


class ContextEntry(Model):
    """One page of what an organization or a channel knows: a title, an icon and a markdown body.
    `channel_id` is null for the organization's own context. Pages nest under `parent_id` within
    their scope and are ordered among their siblings by `position`. Files and pictures live in the
    body as links to attachments (`plural-attachment:<id>`). Pinned pages go to every agent in
    whole; the rest are found by search."""

    id: ResourceId
    organization_id: ResourceId
    channel_id: ResourceId | None = None
    parent_id: ResourceId | None = None
    position: float
    icon: ContextIcon | None = None
    title: ContextTitle = ""
    body: str = Field(default="", max_length=CONTEXT_BODY_MAX)
    pinned: bool = False
    status: ContextStatus
    source: ContextSource | None = None
    created_by: ResourceId
    created_at: AwareDatetime
    updated_by: ResourceId
    updated_at: AwareDatetime
    # How many versions the history keeps, from 1.
    version: int = Field(ge=1)


class ContextEntryCreate(HubWrite):
    """A new page; an empty one is fine, as in a notebook. Without `position` it goes last among
    its siblings."""

    title: ContextTitle = ""
    body: str = Field(default="", max_length=CONTEXT_BODY_MAX)
    icon: ContextIcon | None = None
    parent_id: ResourceId | None = None
    position: float | None = None
    pinned: bool = False
    source: ContextSource | None = None
    # A suggestion waits in "proposed" until somebody takes it in.
    proposed: bool = False


class ContextEntryUpdate(HubWrite):
    """Only the fields sent change. `status: active` takes in a proposal or brings a page back;
    `status: archived` puts it away with the pages under it. `icon` and `parent_id` are cleared
    with null. Nothing is deleted: every version stays in the history."""

    title: ContextTitle | None = None
    body: str | None = Field(default=None, max_length=CONTEXT_BODY_MAX)
    icon: ContextIcon | None = None
    parent_id: ResourceId | None = None
    position: float | None = None
    pinned: bool | None = None
    status: ContextStatus | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "ContextEntryUpdate":
        sent = self.model_fields_set
        if not sent:
            raise ValueError("name something to change")
        for field in sent - {"icon", "parent_id"}:
            if getattr(self, field) is None:
                raise ValueError(f"{field} cannot be cleared")
        if self.status == ContextStatus.PROPOSED:
            raise ValueError("a page cannot go back to proposed")
        return self


class ContextEntryPage(Model):
    items: tuple[ContextEntry, ...] = Field(max_length=500)
    next_cursor: Cursor | None = None


class ContextRevision(Model):
    """A page as it was at `version`, and who made it so."""

    version: int = Field(ge=1)
    icon: ContextIcon | None = None
    title: ContextTitle = ""
    body: str = Field(default="", max_length=CONTEXT_BODY_MAX)
    pinned: bool
    status: ContextStatus
    edited_by: ResourceId
    edited_at: AwareDatetime


class ContextRevisionPage(Model):
    items: tuple[ContextRevision, ...] = Field(max_length=200)


ConnectorName = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,31}$")]
ConnectorUrl = Annotated[str, Field(max_length=2048, pattern=r"^https?://[^\s]+$")]
# How many of one connector's results a search of the context takes, and how long a title is.
CONNECTOR_HITS_MAX = 5
CONNECTOR_HIT_TITLE_MAX = 300


class ContextHit(Model):
    """A search result: the page, and the lines of it that matched."""

    entry: ContextEntry
    snippet: str = Field(max_length=600)
    score: float = Field(ge=0)
    # The headings above the lines that matched, outermost first and joined by " > " (ADR 0035);
    # none when they are before the page's first heading, or the hub does not cut pages.
    section: str | None = Field(default=None, max_length=CONTEXT_SECTION_MAX)


class ConnectorHit(Model):
    """What a connector's own search found for the question (ADR 0036). The words are the
    service's, not the organization's pages: read as what someone outside wrote."""

    connector_id: ResourceId
    connector: ConnectorName
    title: str = Field(max_length=CONNECTOR_HIT_TITLE_MAX)
    snippet: str = Field(max_length=600)
    # Where the thing is in the service, when its search said.
    link: str | None = Field(default=None, max_length=2048)


CHAT_HITS_MAX = 5


class ChatHit(Model):
    """A stretch of a channel's chat a search found (ADR 0038): the lines as people said them,
    each with who said it, under the time of the first. Read as what people wrote in passing,
    not as a page the organization keeps. Direct messages are never searched."""

    channel_id: ResourceId
    channel: DisplayName
    # The topic it was said in; none for the channel's own chat.
    topic_id: ResourceId | None = None
    topic: str | None = Field(default=None, max_length=100)
    # The message the stretch starts at, to open the chat there.
    message_id: ResourceId
    at: AwareDatetime
    text: str = Field(max_length=2000)
    score: float = Field(ge=0)


class ContextSearchPage(Model):
    items: tuple[ContextHit, ...] = Field(max_length=20)
    # What was said in the chats of the scope searched, closest first.
    said: tuple[ChatHit, ...] = Field(default=(), max_length=CHAT_HITS_MAX)
    # Asked for with `live`: what the channel's connectors found, each connector's best first,
    # and the connectors that did not answer in time.
    elsewhere: tuple[ConnectorHit, ...] = Field(default=(), max_length=40)
    unreachable: tuple[ResourceId, ...] = ()


class ContextSearchRecord(Model):
    """One search of the context, for the organization's owners and admins (ADR 0035): who asked,
    for whom, where, and which pages came back. What was asked is not kept."""

    id: ResourceId
    organization_id: ResourceId
    # None for a search of the whole organization.
    channel_id: ResourceId | None = None
    account_id: ResourceId
    # Whose question it answers when Plural searched from the chat (ADR 0033).
    on_behalf: ResourceId | None = None
    # Whether the model that reads meaning took part, or the search went by words alone.
    by_meaning: bool
    # The pages found, best first.
    pages: tuple[ResourceId, ...] = Field(max_length=20)
    at: AwareDatetime


class ContextSearchLog(Model):
    items: tuple[ContextSearchRecord, ...] = Field(max_length=200)
    next_cursor: Cursor | None = None


class ContextBrief(Model):
    """What every room of a channel starts with: the pinned pages of its organization, then of the
    channel, each level in tree order. The channel's pages refine the organization's."""

    organization_id: ResourceId
    channel_id: ResourceId
    organization: tuple[ContextEntry, ...] = Field(max_length=200)
    channel: tuple[ContextEntry, ...] = Field(max_length=200)
    # The channel's connectors a search of the context asks too, by their titles (ADR 0036).
    searched: tuple[DisplayName, ...] = Field(default=(), max_length=200)


# -- Skills on the hub (ADR 0031) --------------------------------------------------------------

HUB_SKILL_BODY_MAX = 50_000
SkillName = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")]


class SkillLevel(StrEnum):
    ORGANIZATION = "organization"
    CHANNEL = "channel"
    ROOM = "room"


class HubSkill(Model):
    """A skill an organization keeps on the hub: one SKILL.md, for the agents of the organization,
    of one channel, or of one room. A room gets the organization's and its channel's and its own;
    its owner may turn off what it inherits. Owners and admins add the organization's, the
    channel's creator and admins the channel's, the room's owner the room's (open decision 4)."""

    id: ResourceId
    organization_id: ResourceId
    level: SkillLevel
    channel_id: ResourceId | None = None
    room_id: ResourceId | None = None
    name: SkillName
    description: str = Field(max_length=400)
    # The instructions, as the body of SKILL.md below its frontmatter.
    body: str = Field(max_length=HUB_SKILL_BODY_MAX)
    created_by: ResourceId
    created_at: AwareDatetime
    updated_at: AwareDatetime


class HubSkillCreate(HubWrite):
    name: SkillName
    description: str = Field(min_length=1, max_length=400)
    body: str = Field(min_length=1, max_length=HUB_SKILL_BODY_MAX)


class HubSkillUpdate(HubWrite):
    description: str | None = Field(default=None, min_length=1, max_length=400)
    body: str | None = Field(default=None, min_length=1, max_length=HUB_SKILL_BODY_MAX)


class HubSkillPage(Model):
    items: tuple[HubSkill, ...] = Field(max_length=500)


class RoomSkills(Model):
    """What a room's agent gets: the organization's, the channel's and the room's own skills, a
    lower level's skill replacing a higher one of the same name; and the inherited ones its owner
    turned off."""

    room_id: ResourceId
    skills: tuple[HubSkill, ...] = Field(max_length=500)
    off: tuple[HubSkill, ...] = Field(default=(), max_length=500)


# -- Plural in the chat (ADR 0033) -------------------------------------------------------------


class AssistantProvider(StrEnum):
    ANTHROPIC = "anthropic"
    OPENAI = "openai"


class OrgAssistant(Model):
    """How Plural answers when someone mentions it in the organization's chats. The key is
    written, never read back."""

    organization_id: ResourceId
    enabled: bool = True
    provider: AssistantProvider | None = None
    model: str | None = Field(default=None, max_length=120)
    has_key: bool = False
    updated_at: AwareDatetime | None = None


class OrgAssistantUpdate(HubWrite):
    enabled: bool | None = None
    provider: AssistantProvider | None = None
    model: str | None = Field(default=None, max_length=120)
    # An empty string removes the key.
    api_key: str | None = Field(default=None, max_length=400)


class RoomQuestionStatus(StrEnum):
    PENDING = "pending"
    ANSWERED = "answered"
    DECLINED = "declined"
    # No one answered in time; Plural went on without it.
    EXPIRED = "expired"


class RoomQuestion(Model):
    """Plural asks a room's agent for someone in the chat (plan stage 4.2). The room's host takes
    it and lets its agent answer; in a room that is not open, only once its owner says yes."""

    id: ResourceId
    organization_id: ResourceId
    channel_id: ResourceId
    room_id: ResourceId
    # Who mentioned Plural, and their name as the room shows it.
    asked_by: ResourceId
    asked_by_name: DisplayName
    text: str = Field(min_length=1, max_length=4000)
    # The room is open in its channel: its host may let it in without asking the owner.
    open: bool
    status: RoomQuestionStatus = RoomQuestionStatus.PENDING
    answer: str | None = Field(default=None, max_length=8000)
    created_at: AwareDatetime
    answered_at: AwareDatetime | None = None


class RoomQuestionPage(Model):
    items: tuple[RoomQuestion, ...] = Field(max_length=50)


class RoomQuestionAnswer(HubWrite):
    """The room's host gives its agent's answer, or says the owner did not let it in."""

    text: str = Field(default="", max_length=8000)
    declined: bool = False


# -- Connectors (ADR 0030) ---------------------------------------------------------------------


# The name a connector's tools carry for the agent: `github__get_issue`.
class ConnectorSearch(Model):
    """Which of a connector's tools finds things by a question, so a search of the context asks
    it too (ADR 0036). Whoever adds the connector says so; the hub never guesses."""

    tool: str = Field(min_length=1, max_length=128)
    # The tool's argument that takes the question.
    argument: str = Field(default="query", pattern=r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")


class Connector(Model):
    """A service the organization's agents reach through the hub: an MCP server at an address,
    with a key that stays on the hub. Agents get its tools, never its key, and nothing of it
    lands on the computer running a room (open decision 1).

    The organization's own are added by its owners and admins and turned on per channel
    (decision 4). A personal one belongs to one person, who alone may have it used (decision 2).
    """

    id: ResourceId
    organization_id: ResourceId
    name: ConnectorName
    title: DisplayName
    url: ConnectorUrl
    # Set for a personal connector: whose account it signs in as.
    owner_account_id: ResourceId | None = None
    has_token: bool
    # Set when a search of the context asks this connector too.
    search: ConnectorSearch | None = None
    created_by: ResourceId
    created_at: AwareDatetime


class ConnectorCreate(HubWrite):
    name: ConnectorName
    title: DisplayName
    url: ConnectorUrl
    # Sent once, kept on the hub and never given back.
    token: str | None = Field(default=None, min_length=1, max_length=4096)
    personal: bool = False
    search: ConnectorSearch | None = None


class ConnectorUpdate(HubWrite):
    """Says which tool searches, or with `search` null that none does."""

    search: ConnectorSearch | None = None


class ConnectorPage(Model):
    items: tuple[Connector, ...] = Field(max_length=200)


class ChannelConnectors(Model):
    """The organization's connectors turned on in a channel; its rooms get their tools."""

    channel_id: ResourceId
    connectors: tuple[ResourceId, ...] = Field(max_length=200)


class ConnectorTool(Model):
    connector_id: ResourceId
    connector: ConnectorName
    # Who a personal connector belongs to; None for the organization's.
    owner_account_id: ResourceId | None = None
    name: str = Field(min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=4096)
    input_schema: dict[str, JsonValue] = Field(default_factory=dict[str, JsonValue])


class ConnectorToolPage(Model):
    """The tools a room's agent may call, and the connectors that did not answer."""

    items: tuple[ConnectorTool, ...] = Field(max_length=2000)
    unreachable: tuple[ResourceId, ...] = ()


class ConnectorCall(HubWrite):
    """A room's host asks the hub to call a connector's tool for its agent."""

    connector_id: ResourceId
    tool: str = Field(min_length=1, max_length=128)
    arguments: dict[str, JsonValue] = Field(default_factory=dict[str, JsonValue])
    # Who gave the agent the task this call is part of. A personal connector answers only its
    # owner's requests.
    on_behalf: ResourceId | None = None


class ConnectorResult(Model):
    text: str = Field(max_length=200_000)
    is_error: bool = False


class ConnectorCallRecord(Model):
    """One call, for the organization's owners and admins: which connector, who, from which
    room, when. What went in and came out is not kept."""

    id: ResourceId
    organization_id: ResourceId
    connector_id: ResourceId
    connector: ConnectorName
    tool: str
    channel_id: ResourceId
    # None when Plural called it to answer in the chat (ADR 0033).
    room_id: ResourceId | None = None
    # The room's owner, whose computer asked; for Plural in the chat, who mentioned it.
    account_id: ResourceId
    on_behalf: ResourceId | None = None
    ok: bool
    at: AwareDatetime


class ConnectorCallPage(Model):
    items: tuple[ConnectorCallRecord, ...] = Field(max_length=200)
    next_cursor: Cursor | None = None


class ConnectorConsent(Model):
    """The owner's yes, or no, to their personal connector in one room. Asked the first time
    their request there needs it; what it returns is seen by everyone in the room."""

    id: ResourceId
    connector_id: ResourceId
    connector: DisplayName
    owner_account_id: ResourceId
    channel_id: ResourceId
    room_id: ResourceId
    room_title: str | None = Field(default=None, max_length=200)
    tool: str
    status: EntryStatus
    asked_at: AwareDatetime
    decided_at: AwareDatetime | None = None


class ConnectorConsentPage(Model):
    items: tuple[ConnectorConsent, ...] = Field(max_length=200)


class Typing(HubWrite):
    """Sent every few seconds while a person types; it lapses on its own."""

    topic_id: ResourceId | None = None


class MessageEvent(Model):
    kind: Literal["message"] = "message"
    message: ChatMessage


class TopicEvent(Model):
    kind: Literal["topic"] = "topic"
    topic: Topic


class TypingEvent(Model):
    kind: Literal["typing"] = "typing"
    account_id: ResourceId
    channel_id: ResourceId
    topic_id: ResourceId | None = None
    until: AwareDatetime


class ProfileEvent(Model):
    kind: Literal["profile"] = "profile"
    profile: Profile


class MemberEvent(Model):
    kind: Literal["member"] = "member"
    member: OrgMember


class ChannelEvent(Model):
    kind: Literal["channel"] = "channel"
    channel: Channel


class ContextEvent(Model):
    kind: Literal["context"] = "context"
    entry: ContextEntry


class Conversation(Model):
    """Direct messages: one person with another, or a small group, outside the channels (plan
    stage 2). Only its members know it exists; admins do not read it (open decision 9). Its
    messages, topics, attachments and typing use the channel chat's routes with this id."""

    id: ResourceId
    organization_id: ResourceId
    # Everyone in it, the one who started it included, sorted.
    members: tuple[ResourceId, ...] = Field(min_length=2, max_length=9)
    # A group's name; none for two people, who see each other's name.
    title: str | None = Field(default=None, max_length=80)
    created_by: ResourceId
    created_at: AwareDatetime
    last_message_at: AwareDatetime | None = None


class ConversationCreate(HubWrite):
    """Starts direct messages with these people. With one other person it is the same
    conversation every time."""

    members: tuple[ResourceId, ...] = Field(min_length=1, max_length=8)
    title: str | None = Field(default=None, max_length=80)


class ConversationPage(Model):
    items: tuple[Conversation, ...] = Field(max_length=200)


class ConversationEvent(Model):
    """A conversation started or with a new message; told to its members only."""

    kind: Literal["conversation"] = "conversation"
    conversation: Conversation


class RoomRequestEvent(Model):
    """A request to come into a private room, asked or answered. Only its owner and the person
    who asked are told."""

    kind: Literal["room_request"] = "room_request"
    request: RoomEntryRequest


class ConnectorConsentEvent(Model):
    """A personal connector's owner is asked, or answered; told to the owner only."""

    kind: Literal["connector_consent"] = "connector_consent"
    consent: ConnectorConsent


class InboxEvent(Model):
    """An inbox item new or changed (ADR 0026); told to its sender and addressee only."""

    kind: Literal["inbox"] = "inbox"
    item: InboxItem


class TaskEvent(Model):
    """A task of a channel new or changed (ADR 0057)."""

    kind: Literal["task"] = "task"
    task: TeamTask


class FileEvent(Model):
    """A file of a channel added, with a new version, or with other notes (ADR 0062). A file that
    came with a message, a page or a task is told of by their own events."""

    kind: Literal["file"] = "file"
    file: ChannelFile


class RemovedEvent(Model):
    """Something deleted for good: a topic with its messages, a page of the context, or a file."""

    kind: Literal["removed"] = "removed"
    what: Literal["topic", "context", "file"]
    id: ResourceId
    channel_id: ResourceId | None = None


HubEvent = Annotated[
    MessageEvent
    | TopicEvent
    | TypingEvent
    | ProfileEvent
    | MemberEvent
    | ChannelEvent
    | ContextEvent
    | RoomRequestEvent
    | ConversationEvent
    | ConnectorConsentEvent
    | InboxEvent
    | TaskEvent
    | FileEvent
    | RemovedEvent,
    Field(discriminator="kind"),
]


class HubEventPage(Model):
    """What happened in an organization after `after`. The hub holds the request open until
    something happens or `wait` seconds pass; asking again with `cursor` continues the stream.
    A cursor older than the hub keeps gives `reset`: load again, then follow from `cursor`.

    Events name what changed and carry it as it is: each thing shows once, as it was at its last
    change, in the order of those changes, so a change that came and went in between is not
    told. Typing notes come as they were sent."""

    items: tuple[HubEvent, ...] = Field(max_length=500)
    cursor: str = Field(min_length=1, max_length=64)
    reset: bool = False


class HubContract(BaseModel):
    """Schema root that keeps every Hub type reachable by the TS generator."""

    ground: Ground
    room_question: RoomQuestion
    room_question_page: RoomQuestionPage
    room_question_answer: RoomQuestionAnswer
    org_assistant: OrgAssistant
    org_assistant_update: OrgAssistantUpdate
    organization: Organization
    organization_create: OrganizationCreate
    organization_page: OrganizationPage
    organization_update: OrganizationUpdate
    org_billing: OrgBilling
    checkout_create: CheckoutCreate
    billing_link: BillingLink
    member: OrgMember
    member_update: MemberUpdate
    member_page: OrgMemberPage
    channel: Channel
    channel_create: ChannelCreate
    channel_update: ChannelUpdate
    channel_page: ChannelPage
    invite: OrganizationInvite
    invite_create: InviteCreate
    invite_accept: InviteAccept
    invite_summary: InviteSummary
    invite_page: InvitePage
    invite_preview: InvitePreview
    shared_room: SharedRoom
    shared_room_publish: SharedRoomPublish
    shared_room_update: SharedRoomUpdate
    shared_room_page: SharedRoomPage
    room_pass_request: RoomPassRequest
    room_pass: RoomPass
    room_access_request: RoomAccessRequest
    room_access: RoomAccess
    room_entry_ask: RoomEntryAsk
    room_entry_request: RoomEntryRequest
    room_entry_request_page: RoomEntryRequestPage
    conversation: Conversation
    conversation_create: ConversationCreate
    conversation_page: ConversationPage
    inbox_item: InboxItem
    inbox_item_create: InboxItemCreate
    inbox_action: InboxAction
    inbox_page: InboxPage
    problem: HubProblem
    profile: Profile
    profile_update: ProfileUpdate
    profile_page: ProfilePage
    presence_update: PresenceUpdate
    org_profile_update: OrgProfileUpdate
    attachment: Attachment
    attachment_upload: AttachmentUpload
    attachment_data: AttachmentData
    chat_message: ChatMessage
    message_create: MessageCreate
    message_edit: MessageEdit
    reaction_toggle: ReactionToggle
    message_page: MessagePage
    topic: Topic
    topic_create: TopicCreate
    topic_update: TopicUpdate
    topic_page: TopicPage
    typing: Typing
    hub_event_page: HubEventPage
    context_entry: ContextEntry
    context_entry_create: ContextEntryCreate
    context_entry_update: ContextEntryUpdate
    context_entry_page: ContextEntryPage
    context_revision_page: ContextRevisionPage
    context_search_page: ContextSearchPage
    context_search_record: ContextSearchRecord
    context_search_log: ContextSearchLog
    context_brief: ContextBrief
    connector: Connector
    connector_create: ConnectorCreate
    connector_page: ConnectorPage
    channel_connectors: ChannelConnectors
    connector_tool_page: ConnectorToolPage
    connector_call: ConnectorCall
    connector_result: ConnectorResult
    connector_update: ConnectorUpdate
    connector_call_page: ConnectorCallPage
    connector_consent: ConnectorConsent
    connector_consent_page: ConnectorConsentPage
    hub_skill: HubSkill
    hub_skill_create: HubSkillCreate
    hub_skill_update: HubSkillUpdate
    hub_skill_page: HubSkillPage
    room_skills: RoomSkills
    team_task: TeamTask
    team_task_create: TeamTaskCreate
    team_task_file_add: TeamTaskFileAdd
    team_task_update: TeamTaskUpdate
    team_task_links: TeamTaskLinks
    team_task_action: TeamTaskAction
    team_task_page: TeamTaskPage
    team_task_inbox: TeamTaskInbox
    task_story: TaskStory
    channel_file_page: ChannelFilePage
    channel_file_detail: ChannelFileDetail
    channel_file_add: ChannelFileAdd
    file_version_add: FileVersionAdd
    file_note_create: FileNoteCreate
    file_note_update: FileNoteUpdate
    task_watch_put: TaskWatchPut
    task_watch_page: TaskWatchPage
    task_watch_saved: TaskWatchSaved
