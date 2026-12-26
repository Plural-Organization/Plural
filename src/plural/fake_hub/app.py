import json
import secrets
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import TypeVar

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from pydantic import BaseModel, ValidationError
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from plural.fake_hub.assistant import Assistant, Brain, default_brain
from plural.fake_hub.chat import Chat
from plural.fake_hub.connectors import Connectors
from plural.fake_hub.context import Context
from plural.fake_hub.files import Files
from plural.fake_hub.inbox import FakeInbox
from plural.fake_hub.skills import Skills
from plural.fake_hub.tasks import Tasks
from plural.protocol.entitlement import EntitlementClaims
from plural.protocol.hub import (
    AccessSource,
    BillingRole,
    Channel,
    ChannelCreate,
    ChannelPage,
    ChannelUpdate,
    EntryStatus,
    HubProblem,
    HubProblemDetail,
    InviteAccept,
    InviteCreate,
    InvitePage,
    InvitePreview,
    InviteRole,
    InviteSummary,
    MemberUpdate,
    Organization,
    OrganizationCreate,
    OrganizationInvite,
    OrganizationPage,
    OrganizationUpdate,
    OrganizationView,
    OrgBilling,
    OrgEntitlements,
    OrgMember,
    OrgMemberPage,
    OrgPlan,
    OrgRole,
    RoomAccess,
    RoomAccessRequest,
    RoomEntry,
    RoomEntryAsk,
    RoomEntryRequest,
    RoomEntryRequestPage,
    RoomPass,
    RoomPassClaims,
    RoomPassRequest,
    RoomRequestEvent,
    RoomStatus,
    RoomVisibility,
    SeatStatus,
    SharedRoom,
    SharedRoomPage,
    SharedRoomPublish,
    SharedRoomUpdate,
)
from plural.protocol.remote import machine_id
from plural.security.entitlement import KEY_PATH, b64decode
from plural.security.identity import (
    InvalidRequest,
    member_id,
    parse_authorization,
    request_message,
    verify_signature,
)
from plural.security.tokens import b64encode

Clock = Callable[[], datetime]
PASS_TTL = timedelta(seconds=60)
# How far from the hub's clock a computer may sign a request, in seconds.
PROOF_SKEW_S = 60
Body = TypeVar("Body", bound=BaseModel)
Item = TypeVar("Item")
IdempotencyToken = tuple[tuple[str, str, str], bytes]

FREE = OrgEntitlements(
    contributor_limit=3,
    channel_limit=2,
    active_shared_room_limit=5,
    history_days=30,
    full_storage=False,
)
PRO = OrgEntitlements(
    contributor_limit=None,
    channel_limit=None,
    active_shared_room_limit=None,
    history_days=None,
    full_storage=True,
)


class FakeHubError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


class FakeHub:
    """The initial Hub contract, deliberately without production auth or persistence."""

    def __init__(
        self,
        clock: Clock,
        relays: tuple[str, ...] = (),
        brain: Brain = default_brain,
        *,
        private_connectors: bool = False,
    ) -> None:
        self.clock = clock
        # The relays a shared room's address may be on; the passes are signed with a test key.
        self.relays = tuple(relay.rstrip("/") for relay in relays)
        self.key = Ed25519PrivateKey.generate()
        self.organizations: dict[str, Organization] = {}
        self.members: dict[tuple[str, str], OrgMember] = {}
        self.channels: dict[str, Channel] = {}
        self.invites: dict[str, OrganizationInvite] = {}
        self.rooms: dict[str, SharedRoom] = {}
        # Asking into private rooms, by id (plan stage 2).
        self.entries: dict[str, RoomEntryRequest] = {}
        self.idempotency: dict[tuple[str, str, str], tuple[bytes, BaseModel, int]] = {}
        self.founders: set[str] = set()
        self.trial_eligible: set[str] = set()
        self.ranks: dict[str, int] = {}
        self.chat = Chat(self)
        self.context = Context(self)
        self.connectors = Connectors(self, private=private_connectors)
        self.skills = Skills(self)
        self.inbox = FakeInbox(self)
        self.tasks = Tasks(self)
        self.files = Files(self)
        self.assistant = Assistant(self, brain)

    @staticmethod
    def _id(prefix: str) -> str:
        return f"{prefix}_{secrets.token_hex(8)}"

    @staticmethod
    def _json(model: BaseModel, status: int = 200) -> JSONResponse:
        return JSONResponse(model.model_dump(mode="json"), status_code=status)

    @staticmethod
    async def _body(request: Request, model: type[Body]) -> Body:
        try:
            return model.model_validate(json.loads(await request.body()))
        except (json.JSONDecodeError, ValidationError) as error:
            raise FakeHubError(422, "invalid_body", "the request body is not valid") from error

    async def _idempotent(
        self, request: Request, account_id: str
    ) -> tuple[IdempotencyToken | None, Response | None]:
        key = request.headers.get("idempotency-key")
        if key is None:
            return None, None
        if not 8 <= len(key) <= 128:
            raise FakeHubError(
                400,
                "bad_idempotency_key",
                "Idempotency-Key must be 8-128 characters",
            )
        identity = (account_id, request.url.path, key)
        body = await request.body()
        previous = self.idempotency.get(identity)
        if previous is None:
            return (identity, body), None
        previous_body, model, status = previous
        if previous_body != body:
            raise FakeHubError(
                409, "idempotency_conflict", "that Idempotency-Key was used for another request"
            )
        return None, self._json(model, status)

    def _remember(
        self, token: IdempotencyToken | None, model: BaseModel, status: int
    ) -> JSONResponse:
        if token is not None:
            identity, body = token
            self.idempotency[identity] = (body, model, status)
        return self._json(model, status)

    async def _machine(self, request: Request) -> tuple[str, str, str]:
        """A host's signed request (ADR 0024). The fake checks that the machine holds the key its
        certificate names, but not who signed the certificate, which a real hub must."""
        refused = FakeHubError(
            401, "signed_out", "sign the request or set X-Plural-Fake-Account on the fake hub"
        )
        try:
            signed = parse_authorization(request.headers.get("authorization"))
            if abs(int(self.clock().timestamp()) - signed.timestamp) > PROOF_SKEW_S:
                raise FakeHubError(
                    401, "signed_out", "this computer's clock is off by more than a minute"
                )
            claims = EntitlementClaims.model_validate_json(
                b64decode(signed.certificate.split(".")[0])
            )
            message = request_message(
                request.method,
                request.url.path,
                await request.body(),
                signed.timestamp,
                signed.nonce,
            )
            if verify_signature(claims.key, message, signed.signature):
                return claims.account, claims.account, member_id(claims.key)
        except (InvalidRequest, ValueError) as error:
            raise refused from error
        raise refused

    async def _identity(self, request: Request) -> tuple[str, str, str | None]:
        account = request.headers.get("x-plural-fake-account")
        if account is None:
            return await self._machine(request)
        name = request.headers.get("x-plural-fake-name", account)
        machine = request.headers.get("x-plural-fake-machine")
        return account, name, machine

    def _page(
        self, request: Request, records: list[tuple[str, Item]]
    ) -> tuple[tuple[Item, ...], str | None]:
        """One page in creation order; the cursor still holds after a record is removed."""
        try:
            limit = int(request.query_params.get("limit", "100"))
            after = int(request.query_params.get("cursor", "-1"))
        except ValueError:
            raise FakeHubError(400, "bad_page", "limit and cursor are not valid") from None
        if not 1 <= limit <= 100:
            raise FakeHubError(400, "bad_page", "limit must be 1-100")
        ranked = sorted(
            (self.ranks.setdefault(key, len(self.ranks)), item) for key, item in records
        )
        rest = [entry for entry in ranked if entry[0] > after]
        shown = rest[:limit]
        cursor = str(shown[-1][0]) if len(rest) > limit else None
        return tuple(item for _, item in shown), cursor

    def _member(self, organization_id: str, account_id: str) -> OrgMember:
        member = self.members.get((organization_id, account_id))
        if member is None:
            raise FakeHubError(404, "not_found", "organization not found")
        return member

    def _channel(self, channel_id: str, account_id: str) -> tuple[Channel, OrgMember]:
        channel = self.channels.get(channel_id)
        if channel is None:
            raise FakeHubError(404, "not_found", "channel not found")
        return channel, self._member(channel.organization_id, account_id)

    @staticmethod
    def _manage(member: OrgMember) -> None:
        if member.role not in (OrgRole.OWNER, OrgRole.ADMIN):
            raise FakeHubError(403, "forbidden", "owner or admin role required")

    def _organization(self, organization_id: str) -> Organization:
        """Entitlements are derived on every read, so a trial ends without anyone writing."""
        organization = self.organizations[organization_id]
        ends = organization.trial_ends_at
        paid = organization.plan != OrgPlan.TEAM_FREE
        trial = ends is not None and self.clock() < ends
        return organization.model_copy(update={"entitlements": PRO if paid or trial else FREE})

    def _view(self, organization_id: str, account_id: str) -> OrganizationView:
        return OrganizationView(
            organization=self._organization(organization_id),
            me=self._member(organization_id, account_id),
        )

    def _start_trial(self, organization_id: str) -> None:
        organization = self.organizations[organization_id]
        if organization_id not in self.trial_eligible or organization.trial_started_at is not None:
            return
        now = self.clock()
        self.organizations[organization_id] = organization.model_copy(
            update={"trial_started_at": now, "trial_ends_at": now + timedelta(days=14)}
        )

    def _members(self, organization_id: str) -> list[OrgMember]:
        return [m for m in self.members.values() if m.organization_id == organization_id]

    def _contributors(self, organization_id: str) -> int:
        return sum(
            m.billing_role == BillingRole.CONTRIBUTOR for m in self._members(organization_id)
        )

    def _check_contributor_limit(self, organization_id: str) -> None:
        limit = self._organization(organization_id).entitlements.contributor_limit
        if limit is not None and self._contributors(organization_id) >= limit:
            raise FakeHubError(
                409, "contributor_limit", "the organization has reached its contributor limit"
            )

    def _own_channel(self, organization_id: str, channel_id: str) -> Channel:
        channel = self.channels.get(channel_id)
        if channel is None or channel.organization_id != organization_id:
            raise FakeHubError(404, "not_found", "channel not found")
        return channel

    def _room(self, channel_id: str, room_id: str) -> SharedRoom:
        room = self.rooms.get(room_id)
        if room is None or room.channel_id != channel_id:
            raise FakeHubError(404, "not_found", "that room is not shared here")
        return room

    def _channels(self, organization_id: str) -> list[Channel]:
        return [c for c in self.channels.values() if c.organization_id == organization_id]

    def _open_channels(self, organization_id: str) -> int:
        return sum(c.archived_at is None for c in self._channels(organization_id))

    def _active_rooms(self, organization_id: str, other_than: str | None = None) -> int:
        channels = {c.id for c in self._channels(organization_id)}
        return sum(
            room.channel_id in channels
            and room.status != RoomStatus.ARCHIVED
            and room.id != other_than
            for room in self.rooms.values()
        )

    def _check_url(self, room_id: str, url: str | None) -> None:
        """A member must not be able to send colleagues to a server of their choosing."""
        if url is not None and url not in {f"{relay}/{room_id}" for relay in self.relays}:
            raise FakeHubError(422, "unknown_relay", "the room is not on a relay of this hub")

    def _archive_rooms(self, belongs: Callable[[SharedRoom], bool]) -> None:
        for room in list(self.rooms.values()):
            if room.status != RoomStatus.ARCHIVED and belongs(room):
                self.rooms[room.id] = room.model_copy(
                    update={"status": RoomStatus.ARCHIVED, "updated_at": self.clock()}
                )

    @staticmethod
    def _may_invite(role: OrgRole, invited: InviteRole) -> bool:
        return role == OrgRole.OWNER or (role == OrgRole.ADMIN and invited == InviteRole.MEMBER)

    def _revoke_invites(self, organization_id: str, creator: str, role: OrgRole | None) -> None:
        """Drop the invites `creator` could no longer make with `role` (None: gone)."""
        for code, invite in list(self.invites.items()):
            if (
                invite.organization_id == organization_id
                and invite.created_by == creator
                and (role is None or not self._may_invite(role, invite.role))
            ):
                del self.invites[code]

    def _close_way_back(self, member: OrgMember, *, gone: bool) -> None:
        """Drop the invite the member came by, for everybody, if it would give back what somebody
        else took from them (`gone`: all of it)."""
        for code, invite in list(self.invites.items()):
            if invite.id == member.invite_id and (
                gone
                or (invite.role == InviteRole.ADMIN and member.role == OrgRole.MEMBER)
                or (
                    invite.billing_role == BillingRole.CONTRIBUTOR
                    and member.billing_role == BillingRole.GUEST
                )
            ):
                del self.invites[code]

    async def list_organizations(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        views = [
            (organization_id, self._view(organization_id, account))
            for organization_id in self.organizations
            if (organization_id, account) in self.members
        ]
        items, cursor = self._page(request, views)
        return self._json(OrganizationPage(items=items, next_cursor=cursor))

    async def create_organization(self, request: Request) -> Response:
        account, name, _ = await self._identity(request)
        token, previous = await self._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self._body(request, OrganizationCreate)
        now = self.clock()
        organization = Organization(
            id=self._id("org"),
            name=asked.name,
            plan=OrgPlan.TEAM_FREE,
            entitlements=FREE,
            created_at=now,
        )
        member = OrgMember(
            organization_id=organization.id,
            account_id=account,
            name=name,
            role=OrgRole.OWNER,
            billing_role=BillingRole.CONTRIBUTOR,
            seat_status=SeatStatus.INACTIVE,
            joined_at=now,
        )
        self.organizations[organization.id] = organization
        self.members[(organization.id, account)] = member
        # A team starts with a place to talk, as Slack and Discord do: no empty sidebar to fill.
        general = Channel(
            id=self._id("ch"),
            organization_id=organization.id,
            name="general",
            description=None,
            created_by=account,
            created_at=now,
        )
        self.channels[general.id] = general
        self.chat.channel_changed(general)
        if account not in self.founders:
            self.founders.add(account)
            self.trial_eligible.add(organization.id)
        return self._remember(token, OrganizationView(organization=organization, me=member), 201)

    async def update_organization(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        if self._member(organization_id, account).role != OrgRole.OWNER:
            raise FakeHubError(403, "forbidden", "owner role required")
        asked = await self._body(request, OrganizationUpdate)
        self.organizations[organization_id] = self.organizations[organization_id].model_copy(
            update={field: getattr(asked, field) for field in asked.model_fields_set}
        )
        return self._json(self._view(organization_id, account))

    async def billing(self, request: Request) -> Response:
        """This hub takes no payments: it says which limits apply and why."""
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._manage(self._member(organization_id, account))
        organization = self._organization(organization_id)
        ends = organization.trial_ends_at
        source = AccessSource.FREE
        if organization.plan != OrgPlan.TEAM_FREE:
            source = AccessSource.GRANT
        elif ends is not None and self.clock() < ends:
            source = AccessSource.TRIAL
        return self._json(
            OrgBilling(
                available=False,
                source=source,
                until=ends if source == AccessSource.TRIAL else None,
                contributors=self._contributors(organization_id),
                rooms=self._active_rooms(organization_id),
            )
        )

    async def no_payments(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        if self._member(organization_id, account).role != OrgRole.OWNER:
            raise FakeHubError(403, "forbidden", "owner role required")
        raise FakeHubError(503, "billing_off", "payments are not set up on this hub")

    async def delete_organization(self, request: Request) -> Response:
        """The organization gone for good: its channels, chat, context, rooms and invites."""
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        if self._member(organization_id, account).role != OrgRole.OWNER:
            raise FakeHubError(403, "forbidden", "owner role required")
        channels = {c.id for c in self.channels.values() if c.organization_id == organization_id}
        self.chat.forget_organization(organization_id, channels)
        self.context.forget_organization(organization_id)
        self.connectors.forget_organization(organization_id)
        self.skills.forget_organization(organization_id)
        self.assistant.forget_organization(organization_id)
        self.tasks.forget_organization(organization_id)
        self.files.forget_channels(channels)
        for room in [r for r in self.rooms.values() if r.channel_id in channels]:
            del self.rooms[room.id]
            self._forget_entries(room.id)
            self.skills.forget_room(room.id)
        for channel in channels:
            del self.channels[channel]
        for invite in [i for i in self.invites.values() if i.organization_id == organization_id]:
            del self.invites[invite.code]
        for key in [key for key in self.members if key[0] == organization_id]:
            del self.members[key]
        del self.organizations[organization_id]
        return Response(status_code=204)

    async def list_members(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._member(organization_id, account)
        records = [(f"{organization_id}/{m.account_id}", m) for m in self._members(organization_id)]
        items, cursor = self._page(request, records)
        return self._json(OrgMemberPage(items=items, next_cursor=cursor))

    async def update_member(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        actor = self._member(organization_id, account)
        self._manage(actor)
        target = self._member(organization_id, str(request.path_params["account"]))
        asked = await self._body(request, MemberUpdate)
        if actor.role != OrgRole.OWNER and (
            asked.role is not None
            or (target.role != OrgRole.MEMBER and target.account_id != account)
        ):
            raise FakeHubError(403, "forbidden", "owner role required")
        if target.role == OrgRole.OWNER and asked.role not in (None, OrgRole.OWNER):
            raise FakeHubError(409, "owner_required", "transfer ownership to someone else first")

        update: dict[str, object] = {}
        if asked.billing_role is not None and asked.billing_role != target.billing_role:
            if asked.billing_role == BillingRole.CONTRIBUTOR:
                self._check_contributor_limit(organization_id)
                update["seat_status"] = SeatStatus.INACTIVE
            else:
                update["seat_status"] = SeatStatus.NONE
            update["billing_role"] = asked.billing_role
        if asked.agent_writes_context is not None:
            update["agent_writes_context"] = asked.agent_writes_context
        if asked.role is not None and asked.role != target.role:
            update["role"] = asked.role
            if asked.role == OrgRole.OWNER:
                self.members[(organization_id, account)] = actor.model_copy(
                    update={"role": OrgRole.ADMIN}
                )
                self._revoke_invites(organization_id, account, OrgRole.ADMIN)
            self._revoke_invites(organization_id, target.account_id, asked.role)
        changed = target.model_copy(update=update)
        self.members[(organization_id, target.account_id)] = changed
        if (asked.role or asked.billing_role) and target.account_id != account:
            self._close_way_back(changed, gone=False)
        return self._json(changed)

    async def remove_member(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        actor = self._member(organization_id, account)
        target = self._member(organization_id, str(request.path_params["account"]))
        if target.account_id != account:
            self._manage(actor)
            if actor.role != OrgRole.OWNER and target.role != OrgRole.MEMBER:
                raise FakeHubError(403, "forbidden", "owner role required")
        elif actor.role == OrgRole.OWNER:
            raise FakeHubError(409, "owner_required", "transfer ownership to someone else first")
        channels = {c.id for c in self._channels(organization_id)}
        self._archive_rooms(
            lambda room: room.channel_id in channels and room.owner_account_id == target.account_id
        )
        self._revoke_invites(organization_id, target.account_id, None)
        if target.account_id != account:
            self._close_way_back(target, gone=True)
        del self.members[(organization_id, target.account_id)]
        self.connectors.forget_member(organization_id, target.account_id)
        self.inbox.forget_member(organization_id, target.account_id)
        self.tasks.forget_member(organization_id, target.account_id)
        return Response(status_code=204)

    async def list_channels(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._member(organization_id, account)
        records = [(c.id, c) for c in self._channels(organization_id)]
        items, cursor = self._page(request, records)
        return self._json(ChannelPage(items=items, next_cursor=cursor))

    async def create_channel(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        member = self._member(organization_id, account)
        self._manage(member)
        token, previous = await self._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self._body(request, ChannelCreate)
        limit = self._organization(organization_id).entitlements.channel_limit
        if limit is not None and self._open_channels(organization_id) >= limit:
            raise FakeHubError(
                409, "channel_limit", "the organization has reached its channel limit"
            )
        channel = Channel(
            id=self._id("ch"),
            organization_id=organization_id,
            name=asked.name,
            description=asked.description,
            created_by=account,
            created_at=self.clock(),
        )
        self.channels[channel.id] = channel
        self.chat.channel_changed(channel)
        return self._remember(token, channel, 201)

    async def update_channel(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._manage(self._member(organization_id, account))
        channel = self._own_channel(organization_id, str(request.path_params["channel"]))
        asked = await self._body(request, ChannelUpdate)
        if channel.archived_at is not None:
            raise FakeHubError(409, "channel_archived", "an archived channel is read-only")
        changed = channel.model_copy(
            update={field: getattr(asked, field) for field in asked.model_fields_set}
        )
        self.channels[channel.id] = changed
        self.chat.channel_changed(changed)
        self.tasks.channel_changed(changed)
        return self._json(changed)

    async def archive_channel(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._manage(self._member(organization_id, account))
        channel = self._own_channel(organization_id, str(request.path_params["channel"]))
        if channel.archived_at is None:
            self.channels[channel.id] = channel.model_copy(update={"archived_at": self.clock()})
            self._archive_rooms(lambda room: room.channel_id == channel.id)
            self.chat.channel_changed(self.channels[channel.id])
        return Response(status_code=204)

    async def create_invite(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        member = self._member(organization_id, account)
        self._manage(member)
        token, previous = await self._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self._body(request, InviteCreate)
        if not self._may_invite(member.role, asked.role):
            raise FakeHubError(403, "forbidden", "owner role required")
        now = self.clock()
        invite = OrganizationInvite(
            id=self._id("inv"),
            organization_id=organization_id,
            code=secrets.token_urlsafe(24),
            role=asked.role,
            billing_role=asked.billing_role,
            max_uses=asked.max_uses,
            uses=0,
            created_by=account,
            created_at=now,
            expires_at=now + timedelta(days=asked.expires_in_days),
        )
        self.invites[invite.code] = invite
        return self._remember(token, invite, 201)

    async def list_invites(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._manage(self._member(organization_id, account))
        records = [
            (invite.id, InviteSummary.model_validate(invite.model_dump(exclude={"code"})))
            for invite in self.invites.values()
            if invite.organization_id == organization_id and invite.expires_at > self.clock()
        ]
        items, cursor = self._page(request, records)
        return self._json(InvitePage(items=items, next_cursor=cursor))

    async def revoke_invite(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._manage(self._member(organization_id, account))
        for code, invite in self.invites.items():
            if (
                invite.id == request.path_params["invite"]
                and invite.organization_id == organization_id
            ):
                del self.invites[code]
                return Response(status_code=204)
        raise FakeHubError(404, "not_found", "invite not found")

    async def preview_invite(self, request: Request) -> Response:
        # The code is the pass, so whoever is not signed in sees where it leads too.
        named = {"authorization", "x-plural-fake-account"} & set(request.headers)
        account = (await self._identity(request))[0] if named else None
        invite = self.invites.get(str(request.path_params["code"]))
        if invite is None or invite.expires_at <= self.clock():
            raise FakeHubError(404, "invalid_invite", "the invite is wrong, used or expired")
        organization = self.organizations[invite.organization_id]
        return self._json(
            InvitePreview(
                organization_id=organization.id,
                name=organization.name,
                logo=organization.logo,
                description=organization.description,
                banner_color=organization.banner_color,
                expires_at=invite.expires_at,
                member=account is not None and (organization.id, account) in self.members,
            )
        )

    async def accept_invite(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        asked = await self._body(request, InviteAccept)
        code = str(request.path_params["code"])
        invite = self.invites.get(code)
        if invite is None or invite.expires_at <= self.clock():
            raise FakeHubError(404, "invalid_invite", "the invite is wrong, used or expired")
        organization_id = invite.organization_id
        if (organization_id, account) in self.members:
            return self._json(self._view(organization_id, account))
        contributor = invite.billing_role == BillingRole.CONTRIBUTOR
        # The second person starts the trial, so its limits already apply to them.
        self._start_trial(organization_id)
        if contributor:
            self._check_contributor_limit(organization_id)
        self.members[(organization_id, account)] = OrgMember(
            organization_id=organization_id,
            account_id=account,
            name=asked.name,
            role=OrgRole(invite.role.value),
            billing_role=invite.billing_role,
            seat_status=SeatStatus.INACTIVE if contributor else SeatStatus.NONE,
            joined_at=self.clock(),
            invite_id=invite.id,
        )
        self.chat.profile(account, asked.name)
        self.chat.member_changed(self.members[(organization_id, account)])
        if invite.uses + 1 >= invite.max_uses:
            del self.invites[code]
        else:
            self.invites[code] = invite.model_copy(update={"uses": invite.uses + 1})
        return self._json(self._view(organization_id, account))

    async def list_rooms(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        channel_id = str(request.path_params["channel"])
        self._channel(channel_id, account)
        records = [
            (r.id, self._seen(r, account))
            for r in self.rooms.values()
            if r.channel_id == channel_id and self._shown(r, account)
        ]
        items, cursor = self._page(request, records)
        return self._json(SharedRoomPage(items=items, next_cursor=cursor))

    async def publish_room(self, request: Request) -> Response:
        account, _, machine = await self._identity(request)
        channel_id = str(request.path_params["channel"])
        room_id = str(request.path_params["room"])
        channel, member = self._channel(channel_id, account)
        asked = await self._body(request, SharedRoomPublish)
        if machine is None or machine != asked.host_machine:
            raise FakeHubError(
                403, "wrong_machine", "the authenticated machine must publish the room"
            )
        self._check_host_key(asked.host_key, machine)
        self._check_url(room_id, asked.url)
        existing = self.rooms.get(room_id)
        if existing is not None and (
            existing.channel_id != channel_id or existing.owner_account_id != account
        ):
            raise FakeHubError(409, "room_conflict", "that room id is already registered")
        archiving = existing is not None and asked.status == RoomStatus.ARCHIVED
        # Archiving frees room under the limits: no seat needed, and allowed while over them.
        if member.billing_role != BillingRole.CONTRIBUTOR and not archiving:
            raise FakeHubError(403, "contributor_required", "a contributor seat is required")
        if existing is not None and existing.status == RoomStatus.ARCHIVED:
            if archiving:
                return self._json(self._seen(existing, account))
            raise FakeHubError(409, "room_archived", "an archived room is read-only")
        if channel.archived_at is not None:
            raise FakeHubError(409, "channel_archived", "an archived channel is read-only")
        now = self.clock()
        room = SharedRoom(
            id=room_id,
            channel_id=channel_id,
            owner_account_id=account,
            host_machine=asked.host_machine,
            title=asked.title,
            repo=asked.repo,
            status=asked.status,
            url=asked.url,
            activity=asked.activity,
            people=asked.people,
            visibility=asked.visibility
            or (existing.visibility if existing is not None else RoomVisibility.OPEN),
            host_key=asked.host_key,
            allowed=existing.allowed if existing is not None else (),
            created_at=existing.created_at if existing is not None else now,
            updated_at=now,
        )
        if existing is not None and archiving:
            # Only the status changes: archiving must not slip a publication past the limits.
            room = existing.model_copy(update={"status": RoomStatus.ARCHIVED, "updated_at": now})
        else:
            self._check_publication(channel.organization_id, room_id, new=existing is None)
            self.members[(channel.organization_id, account)] = member.model_copy(
                update={"seat_status": SeatStatus.ACTIVE}
            )
        self.rooms[room.id] = room
        return self._json(self._seen(room, account), 200 if existing is not None else 201)

    async def update_room(self, request: Request) -> Response:
        account, _, machine = await self._identity(request)
        channel_id = str(request.path_params["channel"])
        channel, member = self._channel(channel_id, account)
        room = self._room_for(channel_id, str(request.path_params["room"]), account)
        asked = await self._body(request, SharedRoomUpdate)
        self._check_url(room.id, asked.url)
        sent = asked.model_fields_set
        archiving = asked.status == RoomStatus.ARCHIVED and sent == {"status"}
        if room.owner_account_id != account:
            if not archiving:
                raise FakeHubError(403, "forbidden", "only the room's owner may change it")
            self._manage(member)
        if room.status == RoomStatus.ARCHIVED:
            if archiving:
                return self._json(self._seen(room, account))
            raise FakeHubError(409, "room_archived", "an archived room is read-only")

        organization_id = channel.organization_id
        if asked.owner_account_id is not None:
            heir = self._member(organization_id, asked.owner_account_id)
            if heir.billing_role != BillingRole.CONTRIBUTOR:
                raise FakeHubError(403, "contributor_required", "the new owner needs a seat")
            self._check_publication(organization_id, room.id, new=False)
        elif not archiving and sent != {"visibility"}:
            # Who may come in is the owner's call from any of their computers; the rest is
            # the host's.
            if machine is None or machine != (asked.host_machine or room.host_machine):
                raise FakeHubError(
                    403, "wrong_machine", "the authenticated machine must host the room"
                )
            self._check_host_key(asked.host_key, machine)
            # A host saying it stopped publishes nothing, so no seat and no limit stands in the way.
            if not (asked.status == RoomStatus.OFFLINE and sent == {"status"}):
                if member.billing_role != BillingRole.CONTRIBUTOR:
                    raise FakeHubError(
                        403, "contributor_required", "a contributor seat is required"
                    )
                self._check_publication(organization_id, room.id, new=False)
                # Running an agent is a team action; a heartbeat of a waiting room is not.
                if asked.status == RoomStatus.RUNNING:
                    self.members[(organization_id, account)] = member.model_copy(
                        update={"seat_status": SeatStatus.ACTIVE}
                    )
        # The key belongs to a computer: on another one it would be the wrong key to expect.
        moved = asked.host_machine not in (None, room.host_machine)
        changed = room.model_copy(
            update={
                **({"host_key": None} if moved else {}),
                **asked.model_dump(include=sent),
                "updated_at": self.clock(),
            }
        )
        self.rooms[room.id] = changed
        return self._json(self._seen(changed, account))

    def _check_host_key(self, key: str | None, machine: str) -> None:
        if key is not None and machine_id(key) != machine:
            raise FakeHubError(403, "wrong_machine", "host_key is not this computer's key")

    async def remove_room(self, request: Request) -> Response:
        """The room leaves the hub: made private by its owner, or deleted by a manager."""
        account, _, _ = await self._identity(request)
        channel_id = str(request.path_params["channel"])
        _, member = self._channel(channel_id, account)
        room = self._room_for(channel_id, str(request.path_params["room"]), account)
        if room.owner_account_id != account:
            self._manage(member)
        del self.rooms[room.id]
        self._forget_entries(room.id)
        self.skills.forget_room(room.id)
        return Response(status_code=204)

    async def room_pass(self, request: Request) -> Response:
        account, _, _ = await self._identity(request)
        channel_id = str(request.path_params["channel"])
        channel, member = self._channel(channel_id, account)
        room = self._room_for(channel_id, str(request.path_params["room"]), account)
        asked = await self._body(request, RoomPassRequest)
        # No limit stands in the way: what is already shared stays readable.
        if channel.archived_at is not None:
            raise FakeHubError(409, "channel_archived", "an archived channel is read-only")
        if room.status == RoomStatus.ARCHIVED:
            raise FakeHubError(409, "room_archived", "an archived room is read-only")
        if room.url is None:
            raise FakeHubError(409, "room_unreachable", "this room cannot be joined from here")
        if self._entry(room, account) not in (RoomEntry.OWNER, RoomEntry.ALLOWED):
            raise FakeHubError(
                403, "not_allowed", "the room is private: ask its owner to let you in"
            )
        now = self.clock()
        claims = RoomPassClaims(
            aud="room",
            room=room.id,
            channel=channel_id,
            account=account,
            name=member.name,
            holder=asked.key,
            iat=now,
            exp=now + PASS_TTL,
        )
        body = claims.model_dump_json().encode()
        signed = f"{b64encode(body)}.{b64encode(self.key.sign(body))}"
        return self._json(RoomPass(room_pass=signed, url=room.url, expires_at=claims.exp))

    async def room_access(self, request: Request) -> Response:
        account, _, machine = await self._identity(request)
        channel_id = str(request.path_params["channel"])
        channel, _ = self._channel(channel_id, account)
        room = self._room(channel_id, str(request.path_params["room"]))
        if room.owner_account_id != account or machine != room.host_machine:
            raise FakeHubError(403, "wrong_machine", "only the room's host may ask")
        asked = await self._body(request, RoomAccessRequest)
        if channel.archived_at is not None:
            raise FakeHubError(409, "channel_archived", "an archived channel is read-only")
        if room.status == RoomStatus.ARCHIVED:
            raise FakeHubError(409, "room_archived", "an archived room is read-only")
        allowed = tuple(
            who
            for who in asked.accounts
            if (channel.organization_id, who) in self.members
            and self._entry(room, who) in (RoomEntry.OWNER, RoomEntry.ALLOWED)
        )
        return self._json(RoomAccess(accounts=allowed))

    def _entry(self, room: SharedRoom, account: str) -> RoomEntry:
        if room.owner_account_id == account:
            return RoomEntry.OWNER
        if room.visibility == RoomVisibility.OPEN or account in room.allowed:
            return RoomEntry.ALLOWED
        pending = any(
            e.room_id == room.id and e.account_id == account and e.status == EntryStatus.PENDING
            for e in self.entries.values()
        )
        return RoomEntry.ASKED if pending else RoomEntry.NONE

    def _shown(self, room: SharedRoom, account: str) -> bool:
        """A hidden room exists only for its owner and who they let in."""
        return room.visibility != RoomVisibility.HIDDEN or self._entry(room, account) in (
            RoomEntry.OWNER,
            RoomEntry.ALLOWED,
        )

    def _room_for(self, channel_id: str, room_id: str, account: str) -> SharedRoom:
        room = self._room(channel_id, room_id)
        if not self._shown(room, account):
            raise FakeHubError(404, "not_found", "room not found")
        return room

    def _seen(self, room: SharedRoom, account: str) -> SharedRoom:
        """The room as this person reads it: who was let in is the owner's to know."""
        entry = self._entry(room, account)
        allowed = room.allowed if entry == RoomEntry.OWNER else ()
        return room.model_copy(update={"entry": entry, "allowed": allowed})

    def _forget_entries(self, room_id: str) -> None:
        for key in [k for k, e in self.entries.items() if e.room_id == room_id]:
            del self.entries[key]

    def _tell_entry(self, room: SharedRoom, entry: RoomEntryRequest) -> None:
        organization_id = self.channels[room.channel_id].organization_id
        only = frozenset({room.owner_account_id, entry.account_id})
        self.chat.tell(organization_id, RoomRequestEvent(request=entry), only)

    def _owned(self, request: Request, account: str) -> SharedRoom:
        channel_id = str(request.path_params["channel"])
        self._channel(channel_id, account)
        room = self._room(channel_id, str(request.path_params["room"]))
        if room.owner_account_id != account:
            raise FakeHubError(403, "forbidden", "only the room's owner decides who comes in")
        return room

    async def ask_entry(self, request: Request) -> Response:
        """A member asks the owner of a private room to let them in."""
        account, _, _ = await self._identity(request)
        channel_id = str(request.path_params["channel"])
        _, member = self._channel(channel_id, account)
        room = self._room_for(channel_id, str(request.path_params["room"]), account)
        asked = await self._body(request, RoomEntryAsk)
        entry = self._entry(room, account)
        if entry in (RoomEntry.OWNER, RoomEntry.ALLOWED):
            raise FakeHubError(409, "already_allowed", "you may already come in")
        if entry == RoomEntry.ASKED:
            raise FakeHubError(409, "already_asked", "the owner has not answered yet")
        made = RoomEntryRequest(
            id=self._id("rq"),
            room_id=room.id,
            channel_id=channel_id,
            room_title=room.title,
            account_id=account,
            name=member.name,
            note=(asked.note or "").strip() or None,
            status=EntryStatus.PENDING,
            created_at=self.clock(),
        )
        self.entries[made.id] = made
        self._tell_entry(room, made)
        return self._json(made, 201)

    async def room_entries(self, request: Request) -> Response:
        """What waits for the owner of this room."""
        account, _, _ = await self._identity(request)
        room = self._owned(request, account)
        items = tuple(
            e
            for e in self.entries.values()
            if e.room_id == room.id and e.status == EntryStatus.PENDING
        )
        return self._json(RoomEntryRequestPage(items=items))

    async def org_entries(self, request: Request) -> Response:
        """Asks into this person's rooms that wait for an answer, and their own still open."""
        account, _, _ = await self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._member(organization_id, account)
        items = tuple(
            e
            for e in self.entries.values()
            if e.status == EntryStatus.PENDING
            and (room := self.rooms.get(e.room_id)) is not None
            and self.channels[room.channel_id].organization_id == organization_id
            and account in (room.owner_account_id, e.account_id)
        )
        return self._json(RoomEntryRequestPage(items=items))

    def _decide(self, room: SharedRoom, who: str, status: EntryStatus) -> None:
        for key, e in list(self.entries.items()):
            if e.room_id == room.id and e.account_id == who and e.status == EntryStatus.PENDING:
                decided = e.model_copy(update={"status": status, "decided_at": self.clock()})
                self.entries[key] = decided
                self._tell_entry(room, decided)

    async def let_in(self, request: Request) -> Response:
        """The owner lets someone into a private room, asked or not."""
        account, _, _ = await self._identity(request)
        room = self._owned(request, account)
        who = str(request.path_params["account"])
        self._member(self.channels[room.channel_id].organization_id, who)
        if who != account and who not in room.allowed:
            if len(room.allowed) >= 200:
                raise FakeHubError(409, "too_many", "a room lets in at most 200 people")
            room = room.model_copy(update={"allowed": (*room.allowed, who)})
            self.rooms[room.id] = room
        self._decide(room, who, EntryStatus.ALLOWED)
        return self._json(self._seen(room, account))

    async def keep_out(self, request: Request) -> Response:
        """The owner says no to someone who asked, or takes back what they let in. The host
        stops letting them stay at its next check with the hub."""
        account, _, _ = await self._identity(request)
        room = self._owned(request, account)
        who = str(request.path_params["account"])
        room = room.model_copy(update={"allowed": tuple(a for a in room.allowed if a != who)})
        self.rooms[room.id] = room
        self._decide(room, who, EntryStatus.DECLINED)
        return self._json(self._seen(room, account))

    async def entitlement_key(self, request: Request) -> Response:
        raw = self.key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
        return JSONResponse({"key": b64encode(raw), "version": 1})

    def _check_publication(self, organization_id: str, room_id: str, *, new: bool) -> None:
        if new:
            self._start_trial(organization_id)
        limits = self._organization(organization_id).entitlements
        rooms = self._active_rooms(organization_id, other_than=room_id)
        if (
            new
            and limits.active_shared_room_limit is not None
            and rooms >= limits.active_shared_room_limit
        ):
            raise FakeHubError(409, "room_limit", "the organization has reached its room limit")
        over = (
            (self._contributors(organization_id), limits.contributor_limit),
            (self._open_channels(organization_id), limits.channel_limit),
            (rooms + 1, limits.active_shared_room_limit),
        )
        if any(limit is not None and used > limit for used, limit in over):
            raise FakeHubError(
                409, "over_limit", "free something or upgrade before publishing again"
            )

    def routes(self) -> list[Route]:
        return [
            Route("/v1/orgs", self.list_organizations, methods=["GET"]),
            Route("/v1/orgs", self.create_organization, methods=["POST"]),
            Route("/v1/orgs/{organization}", self.update_organization, methods=["PATCH"]),
            Route("/v1/orgs/{organization}", self.delete_organization, methods=["DELETE"]),
            Route("/v1/orgs/{organization}/billing", self.billing, methods=["GET"]),
            Route("/v1/orgs/{organization}/billing/{page:str}", self.no_payments, methods=["POST"]),
            Route("/v1/orgs/{organization}/members", self.list_members, methods=["GET"]),
            Route(
                "/v1/orgs/{organization}/members/{account}", self.update_member, methods=["PATCH"]
            ),
            Route(
                "/v1/orgs/{organization}/members/{account}", self.remove_member, methods=["DELETE"]
            ),
            Route("/v1/orgs/{organization}/channels", self.list_channels, methods=["GET"]),
            Route("/v1/orgs/{organization}/channels", self.create_channel, methods=["POST"]),
            Route(
                "/v1/orgs/{organization}/channels/{channel}",
                self.update_channel,
                methods=["PATCH"],
            ),
            Route(
                "/v1/orgs/{organization}/channels/{channel}",
                self.archive_channel,
                methods=["DELETE"],
            ),
            Route("/v1/orgs/{organization}/invites", self.list_invites, methods=["GET"]),
            Route("/v1/orgs/{organization}/invites", self.create_invite, methods=["POST"]),
            Route(
                "/v1/orgs/{organization}/invites/{invite}", self.revoke_invite, methods=["DELETE"]
            ),
            Route("/v1/invites/{code}", self.preview_invite, methods=["GET"]),
            Route("/v1/invites/{code}/accept", self.accept_invite, methods=["POST"]),
            Route("/v1/channels/{channel}/rooms", self.list_rooms, methods=["GET"]),
            Route("/v1/channels/{channel}/rooms/{room}", self.publish_room, methods=["PUT"]),
            Route("/v1/channels/{channel}/rooms/{room}", self.update_room, methods=["PATCH"]),
            Route("/v1/channels/{channel}/rooms/{room}", self.remove_room, methods=["DELETE"]),
            Route("/v1/channels/{channel}/rooms/{room}/pass", self.room_pass, methods=["POST"]),
            Route("/v1/channels/{channel}/rooms/{room}/access", self.room_access, methods=["POST"]),
            Route("/v1/channels/{channel}/rooms/{room}/requests", self.ask_entry, methods=["POST"]),
            Route(
                "/v1/channels/{channel}/rooms/{room}/requests", self.room_entries, methods=["GET"]
            ),
            Route(
                "/v1/channels/{channel}/rooms/{room}/people/{account}",
                self.let_in,
                methods=["PUT"],
            ),
            Route(
                "/v1/channels/{channel}/rooms/{room}/people/{account}",
                self.keep_out,
                methods=["DELETE"],
            ),
            Route("/v1/orgs/{organization}/room-requests", self.org_entries, methods=["GET"]),
            Route(KEY_PATH, self.entitlement_key, methods=["GET"]),
            *self.chat.routes(),
            *self.context.routes(),
            *self.connectors.routes(),
            *self.skills.routes(),
            *self.inbox.routes(),
            *self.tasks.routes(),
            *self.files.routes(),
            *self.assistant.routes(),
        ]


def now_utc() -> datetime:
    return datetime.now(UTC)


def create_app(
    clock: Clock = now_utc,
    relays: tuple[str, ...] = (),
    brain: Brain = default_brain,
    *,
    private_connectors: bool = False,
) -> Starlette:
    hub = FakeHub(clock, relays, brain, private_connectors=private_connectors)

    async def problem(_: Request, error: Exception) -> Response:
        assert isinstance(error, FakeHubError)
        body = HubProblem(error=HubProblemDetail(code=error.code, message=error.message))
        return JSONResponse(body.model_dump(mode="json"), status_code=error.status)

    async def invalid(_: Request, error: Exception) -> Response:
        assert isinstance(error, ValidationError)
        body = HubProblem(
            error=HubProblemDetail(
                code="invalid_resource",
                message="a resource does not match the Hub contract",
            )
        )
        return JSONResponse(body.model_dump(mode="json"), status_code=422)

    app = Starlette(
        routes=hub.routes(),
        exception_handlers={FakeHubError: problem, ValidationError: invalid},
    )
    app.state.hub = hub
    return app
