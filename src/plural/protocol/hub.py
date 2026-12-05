from enum import StrEnum
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from plural.protocol.models import Model
from plural.protocol.remote import Key32

ResourceId = Annotated[str, Field(min_length=3, max_length=64, pattern=r"^[a-z]+_[A-Za-z0-9]+$")]
DisplayName = Annotated[str, Field(min_length=1, max_length=80)]
# A small raster picture kept in the record itself: nothing to fetch, nowhere else to store it.
# Not SVG.
# shortcut: it travels with every read of the organization; keep it elsewhere when lists get heavy.
Logo = Annotated[
    str,
    Field(max_length=48_000, pattern=r"^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$"),
]
Cursor = Annotated[str, Field(min_length=1, max_length=512)]
# Where clients open a room (ADR 0025). The hub takes only addresses on its own relays.
RoomUrl = Annotated[str, Field(max_length=300, pattern=r"^wss?://[^\s?#]+$")]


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


class OrganizationView(Model):
    organization: Organization
    me: OrgMember


class OrganizationCreate(HubWrite):
    name: DisplayName


class OrganizationUpdate(HubWrite):
    """Only the fields sent change; `logo: null` removes the logo."""

    name: DisplayName | None = None
    logo: Logo | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "OrganizationUpdate":
        if not self.model_fields_set:
            raise ValueError("name something to change")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("an organization keeps a name")
        return self


class OrganizationPage(Model):
    items: tuple[OrganizationView, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class MemberUpdate(HubWrite):
    """What changes about a member. Making someone the owner transfers ownership."""

    role: OrgRole | None = None
    billing_role: BillingRole | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "MemberUpdate":
        if self.role is None and self.billing_role is None:
            raise ValueError("name a role or a billing role")
        return self


class OrgMemberPage(Model):
    items: tuple[OrgMember, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class Channel(Model):
    id: ResourceId
    organization_id: ResourceId
    name: DisplayName
    description: str | None = Field(default=None, max_length=500)
    created_by: ResourceId
    created_at: AwareDatetime
    archived_at: AwareDatetime | None = None


class ChannelCreate(HubWrite):
    name: DisplayName
    description: str | None = Field(default=None, max_length=500)


class ChannelUpdate(HubWrite):
    """Only the fields sent change; `description: null` clears the description."""

    name: DisplayName | None = None
    description: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def changes_something(self) -> "ChannelUpdate":
        if not self.model_fields_set:
            raise ValueError("name something to change")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("a channel keeps a name")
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


class InviteCreate(HubWrite):
    role: InviteRole = InviteRole.MEMBER
    billing_role: BillingRole = BillingRole.GUEST
    max_uses: int = Field(default=1, ge=1, le=100)
    expires_in_days: int = Field(default=7, ge=1, le=30)


class InviteAccept(HubWrite):
    name: DisplayName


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
    created_at: AwareDatetime
    updated_at: AwareDatetime


class SharedRoomPublish(HubWrite):
    host_machine: ResourceId
    title: str | None = Field(default=None, max_length=120)
    repo: str | None = Field(default=None, max_length=200)
    status: RoomStatus
    url: RoomUrl | None = None


class SharedRoomUpdate(HubWrite):
    """A change to a room that is already shared; it never creates one.

    A host sends its heartbeat this way, so it cannot bring back a room that was made private.
    Only the fields sent change; `title`, `repo` and `url` are cleared with `null`.
    `owner_account_id` hands the room over and is sent alone.
    """

    status: RoomStatus | None = None
    title: str | None = Field(default=None, max_length=120)
    repo: str | None = Field(default=None, max_length=200)
    host_machine: ResourceId | None = None
    owner_account_id: ResourceId | None = None
    url: RoomUrl | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "SharedRoomUpdate":
        sent = self.model_fields_set
        if not sent:
            raise ValueError("name something to change")
        for field in ("status", "host_machine", "owner_account_id"):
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


class HubProblemDetail(Model):
    code: str = Field(min_length=1, max_length=80)
    message: str = Field(min_length=1, max_length=500)


class HubProblem(Model):
    error: HubProblemDetail


class HubContract(BaseModel):
    """Schema root that keeps every Hub type reachable by the TS generator."""

    organization: Organization
    organization_create: OrganizationCreate
    organization_page: OrganizationPage
    organization_update: OrganizationUpdate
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
    shared_room: SharedRoom
    shared_room_publish: SharedRoomPublish
    shared_room_update: SharedRoomUpdate
    shared_room_page: SharedRoomPage
    room_pass_request: RoomPassRequest
    room_pass: RoomPass
    room_access_request: RoomAccessRequest
    room_access: RoomAccess
    inbox_item: InboxItem
    inbox_item_create: InboxItemCreate
    inbox_action: InboxAction
    inbox_page: InboxPage
    problem: HubProblem
