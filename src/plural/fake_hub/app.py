import json
import secrets
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import TypeVar

from pydantic import BaseModel, ValidationError
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from plural.protocol.hub import (
    BillingRole,
    Channel,
    ChannelCreate,
    ChannelPage,
    HubProblem,
    HubProblemDetail,
    InviteAccept,
    InviteCreate,
    Organization,
    OrganizationCreate,
    OrganizationInvite,
    OrganizationPage,
    OrganizationView,
    OrgEntitlements,
    OrgMember,
    OrgPlan,
    OrgRole,
    RoomStatus,
    SeatStatus,
    SharedRoom,
    SharedRoomPage,
    SharedRoomPublish,
)

Clock = Callable[[], datetime]
Body = TypeVar("Body", bound=BaseModel)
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

    def __init__(self, clock: Clock) -> None:
        self.clock = clock
        self.organizations: dict[str, Organization] = {}
        self.members: dict[tuple[str, str], OrgMember] = {}
        self.channels: dict[str, Channel] = {}
        self.invites: dict[str, OrganizationInvite] = {}
        self.rooms: dict[str, SharedRoom] = {}
        self.idempotency: dict[tuple[str, str, str], tuple[bytes, BaseModel, int]] = {}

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

    @staticmethod
    def _identity(request: Request) -> tuple[str, str, str | None]:
        account = request.headers.get("x-plural-fake-account")
        if account is None:
            raise FakeHubError(
                401, "signed_out", "set X-Plural-Fake-Account when using the fake hub"
            )
        name = request.headers.get("x-plural-fake-name", account)
        machine = request.headers.get("x-plural-fake-machine")
        return account, name, machine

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

    def _view(self, organization: Organization, account_id: str) -> OrganizationView:
        return OrganizationView(
            organization=organization,
            me=self._member(organization.id, account_id),
        )

    def _start_trial(self, organization_id: str) -> None:
        organization = self.organizations[organization_id]
        if organization.trial_started_at is not None:
            return
        now = self.clock()
        self.organizations[organization_id] = organization.model_copy(
            update={
                "trial_started_at": now,
                "trial_ends_at": now + timedelta(days=14),
                "entitlements": PRO,
            }
        )

    async def list_organizations(self, request: Request) -> Response:
        account, _, _ = self._identity(request)
        views = [
            self._view(organization, account)
            for organization in self.organizations.values()
            if (organization.id, account) in self.members
        ]
        return self._json(OrganizationPage(items=tuple(views)))

    async def create_organization(self, request: Request) -> Response:
        account, name, _ = self._identity(request)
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
            seat_status=SeatStatus.ACTIVE,
            joined_at=now,
        )
        self.organizations[organization.id] = organization
        self.members[(organization.id, account)] = member
        return self._remember(token, OrganizationView(organization=organization, me=member), 201)

    async def list_channels(self, request: Request) -> Response:
        account, _, _ = self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._member(organization_id, account)
        channels = tuple(
            channel
            for channel in self.channels.values()
            if channel.organization_id == organization_id
        )
        return self._json(ChannelPage(items=channels))

    async def create_channel(self, request: Request) -> Response:
        account, _, _ = self._identity(request)
        organization_id = str(request.path_params["organization"])
        member = self._member(organization_id, account)
        self._manage(member)
        token, previous = await self._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self._body(request, ChannelCreate)
        organization = self.organizations[organization_id]
        current = [
            channel
            for channel in self.channels.values()
            if channel.organization_id == organization_id and channel.archived_at is None
        ]
        limit = organization.entitlements.channel_limit
        if limit is not None and len(current) >= limit:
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
        return self._remember(token, channel, 201)

    async def create_invite(self, request: Request) -> Response:
        account, _, _ = self._identity(request)
        organization_id = str(request.path_params["organization"])
        self._manage(self._member(organization_id, account))
        token, previous = await self._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self._body(request, InviteCreate)
        invite = OrganizationInvite(
            id=self._id("inv"),
            organization_id=organization_id,
            code=secrets.token_urlsafe(24),
            role=asked.role,
            billing_role=asked.billing_role,
            expires_at=self.clock() + timedelta(days=7),
        )
        self.invites[invite.code] = invite
        return self._remember(token, invite, 201)

    async def accept_invite(self, request: Request) -> Response:
        account, _, _ = self._identity(request)
        asked = await self._body(request, InviteAccept)
        code = str(request.path_params["code"])
        invite = self.invites.get(code)
        if invite is None or invite.expires_at <= self.clock():
            raise FakeHubError(404, "invalid_invite", "the invite is wrong, used or expired")
        key = (invite.organization_id, account)
        member = self.members.get(key)
        if member is None:
            contributors = sum(
                other.billing_role == BillingRole.CONTRIBUTOR
                for (organization_id, _), other in self.members.items()
                if organization_id == invite.organization_id
            )
            organization = self.organizations[invite.organization_id]
            limit = organization.entitlements.contributor_limit
            if (
                invite.billing_role == BillingRole.CONTRIBUTOR
                and limit is not None
                and contributors >= limit
            ):
                raise FakeHubError(
                    409, "contributor_limit", "the organization has reached its contributor limit"
                )
            member = OrgMember(
                organization_id=invite.organization_id,
                account_id=account,
                name=asked.name,
                role=OrgRole(invite.role.value),
                billing_role=invite.billing_role,
                seat_status=(
                    SeatStatus.INACTIVE
                    if invite.billing_role == BillingRole.CONTRIBUTOR
                    else SeatStatus.NONE
                ),
                joined_at=self.clock(),
            )
            self.members[key] = member
        del self.invites[code]
        self._start_trial(invite.organization_id)
        return self._json(self._view(self.organizations[invite.organization_id], account))

    async def list_rooms(self, request: Request) -> Response:
        account, _, _ = self._identity(request)
        channel_id = str(request.path_params["channel"])
        self._channel(channel_id, account)
        rooms = tuple(room for room in self.rooms.values() if room.channel_id == channel_id)
        return self._json(SharedRoomPage(items=rooms))

    async def publish_room(self, request: Request) -> Response:
        account, _, machine = self._identity(request)
        channel_id = str(request.path_params["channel"])
        room_id = str(request.path_params["room"])
        channel, member = self._channel(channel_id, account)
        if member.billing_role != BillingRole.CONTRIBUTOR:
            raise FakeHubError(403, "contributor_required", "a contributor seat is required")
        asked = await self._body(request, SharedRoomPublish)
        if machine is None or machine != asked.host_machine:
            raise FakeHubError(
                403, "wrong_machine", "the authenticated machine must publish the room"
            )
        existing = self.rooms.get(room_id)
        if existing is not None and (
            existing.channel_id != channel_id or existing.owner_account_id != account
        ):
            raise FakeHubError(409, "room_conflict", "that room id is already registered")
        self._start_trial(channel.organization_id)
        organization = self.organizations[channel.organization_id]
        active = sum(
            room.channel_id in self.channels
            and self.channels[room.channel_id].organization_id == channel.organization_id
            and room.status != RoomStatus.ARCHIVED
            for room in self.rooms.values()
            if room.id != room_id
        )
        limit = organization.entitlements.active_shared_room_limit
        if existing is None and limit is not None and active >= limit:
            raise FakeHubError(409, "room_limit", "the organization has reached its room limit")
        now = self.clock()
        room = SharedRoom(
            id=room_id,
            channel_id=channel_id,
            owner_account_id=account,
            host_machine=asked.host_machine,
            title=asked.title,
            repo=asked.repo,
            status=asked.status,
            created_at=existing.created_at if existing is not None else now,
            updated_at=now,
        )
        self.rooms[room.id] = room
        return self._json(room, 200 if existing is not None else 201)

    def routes(self) -> list[Route]:
        return [
            Route("/v1/orgs", self.list_organizations, methods=["GET"]),
            Route("/v1/orgs", self.create_organization, methods=["POST"]),
            Route("/v1/orgs/{organization}/channels", self.list_channels, methods=["GET"]),
            Route("/v1/orgs/{organization}/channels", self.create_channel, methods=["POST"]),
            Route("/v1/orgs/{organization}/invites", self.create_invite, methods=["POST"]),
            Route("/v1/invites/{code}/accept", self.accept_invite, methods=["POST"]),
            Route("/v1/channels/{channel}/rooms", self.list_rooms, methods=["GET"]),
            Route("/v1/channels/{channel}/rooms/{room}", self.publish_room, methods=["PUT"]),
        ]


def now_utc() -> datetime:
    return datetime.now(UTC)


def create_app(clock: Clock = now_utc) -> Starlette:
    hub = FakeHub(clock)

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
