from enum import StrEnum
from typing import Annotated

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from plural.protocol.models import Model

ResourceId = Annotated[str, Field(min_length=3, max_length=64, pattern=r"^[a-z]+_[A-Za-z0-9]+$")]
DisplayName = Annotated[str, Field(min_length=1, max_length=80)]
Cursor = Annotated[str, Field(min_length=1, max_length=512)]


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


class OrganizationView(Model):
    organization: Organization
    me: OrgMember


class OrganizationCreate(HubWrite):
    name: DisplayName


class OrganizationPage(Model):
    items: tuple[OrganizationView, ...] = Field(max_length=100)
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


class ChannelPage(Model):
    items: tuple[Channel, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class OrganizationInvite(Model):
    id: ResourceId
    organization_id: ResourceId
    code: str = Field(min_length=16, max_length=128)
    role: InviteRole
    billing_role: BillingRole
    expires_at: AwareDatetime


class InviteCreate(HubWrite):
    role: InviteRole = InviteRole.MEMBER
    billing_role: BillingRole = BillingRole.GUEST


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
    created_at: AwareDatetime
    updated_at: AwareDatetime


class SharedRoomPublish(HubWrite):
    host_machine: ResourceId
    title: str | None = Field(default=None, max_length=120)
    repo: str | None = Field(default=None, max_length=200)
    status: RoomStatus


class SharedRoomPage(Model):
    items: tuple[SharedRoom, ...] = Field(max_length=100)
    next_cursor: Cursor | None = None


class HubProblemDetail(Model):
    code: str = Field(min_length=1, max_length=80)
    message: str = Field(min_length=1, max_length=500)


class HubProblem(Model):
    error: HubProblemDetail


class HubContract(BaseModel):
    """Schema root that keeps every initial Hub type reachable by the TS generator."""

    organization: Organization
    organization_create: OrganizationCreate
    organization_page: OrganizationPage
    channel: Channel
    channel_create: ChannelCreate
    channel_page: ChannelPage
    invite: OrganizationInvite
    invite_create: InviteCreate
    invite_accept: InviteAccept
    shared_room: SharedRoom
    shared_room_publish: SharedRoomPublish
    shared_room_page: SharedRoomPage
    problem: HubProblem
