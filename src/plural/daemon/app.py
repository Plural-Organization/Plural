import asyncio
import json
import re
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal, Self

from pydantic import BaseModel, Field, ValidationError, model_validator
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from plural import __version__
from plural.agent_setup import AgentSetup, AgentSetupError, Choice
from plural.bridge.config import ConfigError as BridgeConfigError
from plural.bridge.platform import PlatformError
from plural.bridge.service import BridgeService
from plural.daemon import hub as hub_routes
from plural.daemon.channel import is_local
from plural.daemon.confirm import Confirm, SystemConfirm
from plural.daemon.folders import FolderPickerUnavailable, Folders
from plural.daemon.github import GitHub
from plural.daemon.guard import LoopbackGuard
from plural.daemon.operations import Operations, Problem
from plural.daemon.pulls import LineRemark
from plural.daemon.remote.link import POLL_S, RemoteLink
from plural.daemon.remote.routes import RemoteRoutes
from plural.daemon.remote.store import RemoteStore, RemoteStoreError
from plural.daemon.rooms import Rooms
from plural.daemon.tasks import TaskDesk
from plural.daemon.terminal import SystemTerminal, Terminal, TerminalUnavailable
from plural.host import extras, tools
from plural.host.account import AccountError, AccountStore
from plural.host.config import DEFAULT_RELAY_URL, HostSettings
from plural.host.hub import HubClient
from plural.host.system import computer_user
from plural.protocol.commands import ClientInfo
from plural.protocol.entitlement import EntitlementClaims
from plural.protocol.hub import RoomVisibility, TaskWatchPut
from plural.security.accounts_key import AccountsKey
from plural.security.entitlement import InvalidEntitlement
from plural.security.replay import ReplayGuard
from plural.security.tokens import b64decode
from plural.storage.running import running_rooms

DEFAULT_PORT = 47831
DEFAULT_ORIGINS = ("https://plrl.host", "https://www.plrl.host")
TICKET_WINDOW = timedelta(minutes=5)


class Sharing(BaseModel):
    # `shared` shows the room in `channel` on the hub. A private room never reaches it, and one
    # field without the other is refused rather than guessed.
    visibility: Literal["private", "shared"] = "private"
    channel: str | None = Field(default=None, max_length=64, pattern=r"^[a-z]+_[A-Za-z0-9]+$")

    @model_validator(mode="after")
    def _shared_names_a_channel(self) -> Self:
        if (self.visibility == "shared") != (self.channel is not None):
            raise ValueError("a shared room names a channel and a private one does not")
        return self


class RelayUse(BaseModel):
    # Off the relay until somebody opens the room to others; one that was open comes back open.
    # A client that does not know this leaves it out and gets a room on the relay, as ever.
    relay_on_request: bool = False


class Placed(Sharing):
    # Who in the channel sees and may enter a shared room; left out, everyone in the organization
    # (a continued room keeps what it had).
    audience: RoomVisibility | None = None
    # The organization a private room is listed under on this computer.
    organization: str | None = Field(default=None, max_length=64, pattern=r"^[a-z]+_[A-Za-z0-9]+$")

    @model_validator(mode="after")
    def _placed_once(self) -> Self:
        if self.audience is not None and self.channel is None:
            raise ValueError("only a shared room has an audience")
        if self.organization is not None and self.channel is not None:
            raise ValueError("a shared room is listed by its channel")
        return self


class Resume(Placed, RelayUse):
    pass


class StartRoom(Placed, RelayUse):
    folder: str
    title: str | None = None
    agent: Choice | None = None  # the provider and model; a key is never sent, the daemon has it
    # A room that stays on this computer: no relay, a link only this computer reaches. For the apps
    # on this computer (a helper's private worker), never for a page.
    local: bool = False
    # A git worktree of its own, on a branch cut from what the folder has checked out (ADR 0044).
    worktree: bool = False

    @model_validator(mode="after")
    def _local_stays_private(self) -> Self:
        if self.local and self.channel is not None:
            raise ValueError("a room that stays here is not shared")
        return self


TASK_ID = re.compile(r"[a-z]+_[A-Za-z0-9]{1,60}")


class TakeTask(RelayUse):
    folder: str  # the person's clone of the task's repository
    # The version of the task's text they read.
    text_version: int = Field(ge=1)
    agent: Choice | None = None
    # An admin takes it from who has it.
    over: bool = False


class ReadChange(BaseModel):
    folder: str  # the person's clone of the task's repository


class GiveRemarks(BaseModel):
    # The commit they read.
    head: str = Field(pattern=r"^[0-9a-f]{40}([0-9a-f]{24})?$")
    remarks: tuple[LineRemark, ...] = Field(min_length=1, max_length=50)


class SendForReview(BaseModel):
    # The pull request's words, as the person saw them.
    title: str = Field(min_length=1, max_length=200, pattern=r"\S")
    text: str = Field(default="", max_length=20_000)
    # Which list of uncommitted files they saw: those go along, and no others.
    files: str = Field(max_length=64)


class HandOver(BaseModel):
    # What is done and what is left, as the person saw it.
    note: str = Field(default="", max_length=8_000)
    # A colleague's account; null is whoever takes it first.
    to_account: str | None = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    # As for `SendForReview`.
    files: str = Field(max_length=64)


class BridgeSave(BaseModel):
    values: dict[str, str] = {}
    enabled: bool | None = None


class BridgeTest(BaseModel):
    values: dict[str, str] = {}  # typed and not saved yet


class TakeOver(BaseModel):
    folder: str
    # This person's own link to the room whose host was offered to them, with their token.
    link: str = Field(min_length=20, max_length=2000)


class RegisterFolder(BaseModel):
    path: str = Field(min_length=1, max_length=4096)


class SaveFile(BaseModel):
    path: str = Field(min_length=1, max_length=4096)
    text: str
    version: str


class Clone(BaseModel):
    repo: str = Field(min_length=1, max_length=300)


class SetAgent(BaseModel):
    agent: Choice


class AgentKey(BaseModel):
    preset: str
    key: str


class AgentTest(BaseModel):
    choice: Choice
    key: str | None = None  # a key typed but not saved yet


class AgentInstall(BaseModel):
    tool: tools.Tool | None = None
    extra: extras.Extra | None = None


class AgentSignIn(BaseModel):
    tool: tools.Tool


def linked_account(store: AccountStore) -> tuple[str, str] | None:
    """The account id and email this computer is linked to, or None."""
    try:
        entitlement = store.load()
    except AccountError:
        return None
    if entitlement is None:
        return None
    try:
        body = b64decode(entitlement.certificate.split(".")[0])
        return EntitlementClaims.model_validate_json(body).account, entitlement.email
    except (ValueError, ValidationError):
        return None


class Daemon:
    def __init__(
        self,
        accounts: AccountStore,
        key: AccountsKey,
        folders: Folders,
        operations: Operations,
        terminal: Terminal,
        bridges: BridgeService,
        github: GitHub,
    ) -> None:
        self._operations = operations
        self._bridges = bridges
        self._agent = operations.agent
        self._terminal = terminal
        self._accounts = accounts
        self._key = key
        self._folders = folders
        self._github = github
        self._tasks = TaskDesk(accounts, operations, github)
        self._tickets = ReplayGuard(TICKET_WINDOW)

    def authorize(self, request: Request) -> str:
        """Checks the ticket and that it names this computer's account. Returns the email.

        The person at this computer, on the socket only they can open (ADR 0022), needs neither a
        ticket nor an account: the answer is the linked email, or an empty one.
        """
        if is_local(request.scope):
            linked = linked_account(self._accounts)
            return linked[1] if linked else ""
        scheme, _, ticket = request.headers.get("authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not ticket:
            raise Problem(401, "no_ticket", "sign in on the web client first")
        verifier = self._key.verifier
        if verifier is None:
            raise Problem(503, "key_unavailable", "the accounts key has not been read yet")
        now = self._key.now()
        try:
            claims = verifier.ticket(ticket, now=now, audience="daemon")
        except InvalidEntitlement as error:
            if error.reason in ("forged", "expired"):
                # A new key of the accounts service, or this computer's clock was set since.
                self._key.suspect()
            raise Problem(
                401, "bad_ticket", f"the ticket is {error.reason}", reason=error.reason
            ) from error
        linked = linked_account(self._accounts)
        if linked is None:
            raise Problem(409, "not_linked", "run `plural login` on this computer")
        account, email = linked
        if claims.account != account:
            # Whose it is, never to a page: anyone at this computer may make one ask.
            raise Problem(403, "wrong_account", "this computer belongs to another account")
        if not self._tickets.fresh(claims.nonce, now):
            raise Problem(401, "ticket_used", "that ticket was already used")
        return email

    def authorize_account(self, request: Request) -> str:
        """Like `authorize`, for what only an account may do (remote control): on the socket too,
        a computer that is not linked has none, and the email is the linked one."""
        email = self.authorize(request)
        if not email:
            raise Problem(409, "not_linked", "run `plural login` on this computer")
        return email

    def person(self, request: Request) -> str:
        """The name a room started for this request carries."""
        if is_local(request.scope):
            linked = linked_account(self._accounts)
            return linked[1].split("@")[0] if linked else computer_user()
        return self.authorize(request).split("@")[0]

    async def status(self, _: Request) -> Response:
        linked = linked_account(self._accounts)
        # `audience`: this daemon takes `audience` and `organization` when it starts a room;
        # `continues`: when it continues a saved session or another agent's too. An older one
        # ignores them, which would open a room meant to be restricted. `worktrees`: it starts
        # a room in a worktree of its own when asked; an older one would start it in the folder.
        body = {"daemon": True, "version": __version__, "linked": linked is not None}
        return JSONResponse({**body, "audience": True, "continues": True, "worktrees": True})

    async def account(self, request: Request) -> Response:
        if is_local(request.scope):
            linked = linked_account(self._accounts)
            return JSONResponse({"email": linked[1] if linked else None})
        return JSONResponse({"email": self.authorize(request)})

    async def pick_folder(self, request: Request) -> Response:
        self.authorize(request)
        try:
            picked = await self._folders.pick()
        except FolderPickerUnavailable as error:
            raise Problem(409, "no_folder_dialog", str(error)) from error
        if picked is None:
            return JSONResponse({"folder": None})
        folder_id, path = picked
        return JSONResponse({"folder": folder_id, "name": path.name})

    async def github_repos(self, request: Request) -> Response:
        self.authorize(request)
        return JSONResponse(await self._github.repos())

    async def clone_repo(self, request: Request) -> Response:
        """Clones a GitHub repository into the projects folder and names it like a picked one."""
        self.authorize(request)
        body = await _body(request, Clone)
        path, cloned = await self._github.clone(body.repo)
        folder_id, resolved = self._folders.remember(path)
        # As with a picked folder, a page learns its name only; the apps here learn the path.
        local = {"path": str(resolved)} if is_local(request.scope) else {}
        return JSONResponse({"folder": folder_id, "name": resolved.name, "cloned": cloned, **local})

    async def register_folder(self, request: Request) -> Response:
        """A folder the app chose itself, in its own dialog, named by its path: it gets an id like
        one picked here. Only the apps on this computer may name a path (ADR 0022); a page never."""
        _require_local(request)
        body = await _body(request, RegisterFolder)
        path = Path(body.path)
        if not path.is_absolute():
            raise Problem(400, "bad_folder", "a folder is named by its whole path")
        if not await asyncio.to_thread(path.is_dir):
            raise Problem(400, "bad_folder", "that is not a folder on this computer")
        folder_id, resolved = self._folders.remember(path)
        # The path as the daemon names it, symlinks resolved: the one the app's lists use.
        return JSONResponse({"folder": folder_id, "name": resolved.name, "path": str(resolved)})

    async def start_room(self, request: Request) -> Response:
        name = self.person(request)
        body = await _body(request, StartRoom)
        if body.local:
            _require_local(request)
        folder = self._folders.get(body.folder)
        if folder is None:
            raise Problem(400, "unknown_folder", "choose the folder again")
        choice = body.agent or self._agent.current()
        room = await self._operations.start(
            folder,
            body.title,
            audience=body.audience,
            organization=body.organization,
            name=name,
            choice=choice,
            relay_on_request=body.relay_on_request,
            local=body.local,
            channel=body.channel,
            worktree=body.worktree,
        )
        return JSONResponse(room, 201)

    async def take_task(self, request: Request) -> Response:
        """Takes a task of a team and starts a session for it. It reaches a remote with the
        person's own sign-in: for the apps on this computer only."""
        _require_local(request)
        task = _hub_id(request, "task")
        body = await _body(request, TakeTask)
        folder = self._folders.get(body.folder)
        if folder is None:
            raise Problem(400, "unknown_folder", "choose the folder again")
        started = await self._tasks.take(
            task,
            body.text_version,
            folder,
            name=self.person(request),
            choice=body.agent or self._agent.current(),
            relay_on_request=body.relay_on_request,
            over=body.over,
        )
        return JSONResponse(started, 201)

    async def task_change(self, request: Request) -> Response:
        """Fetches the work on a task to read it. It reaches a remote with the person's own
        sign-in, as `take_task` does."""
        _require_local(request)
        body = await _body(request, ReadChange)
        folder = self._folders.get(body.folder)
        if folder is None:
            raise Problem(400, "unknown_folder", "choose the folder again")
        return JSONResponse(await self._tasks.change(_hub_id(request, "task"), folder))

    async def task_remarks(self, request: Request) -> Response:
        """Writes on GitHub in the person's name: for the apps on this computer only."""
        _require_local(request)
        body = await _body(request, GiveRemarks)
        return JSONResponse(
            await self._tasks.remark(_hub_id(request, "task"), body.head, body.remarks), 201
        )

    async def watch_events(self, request: Request) -> Response:
        """Has events of a repository suggest tasks in a channel (ADR 0061). It sets up a webhook
        with the person's own sign-in: for the apps on this computer only."""
        _require_local(request)
        asked = await _body(request, TaskWatchPut)
        return JSONResponse(await self._tasks.watch(_hub_id(request, "channel"), asked))

    async def unwatch_events(self, request: Request) -> Response:
        _require_local(request)
        channel, watch = _hub_id(request, "channel"), _hub_id(request, "watch")
        return JSONResponse(await self._tasks.unwatch(channel, watch))

    async def take_over_room(self, request: Request) -> Response:
        """Start a host here that takes over a room whose host was offered to this person."""
        name = self.person(request)
        body = await _body(request, TakeOver)
        folder = self._folders.get(body.folder)
        if folder is None:
            raise Problem(400, "unknown_folder", "choose the folder again")
        room = await self._operations.take_over(folder, body.link, name=name)
        return JSONResponse(room, 201)

    async def hub(self, request: Request) -> Response:
        """The app's requests to the hub, signed as this computer's account. A web page asks the
        hub itself, with its own session."""
        _require_local(request)
        return await hub_routes.forward(self._accounts, request)

    async def set_room_agent(self, request: Request) -> Response:
        self.authorize(request)
        body = await _body(request, SetAgent)
        room = str(request.path_params["room"])
        label = await self._operations.set_agent(room, body.agent, as_default=True)
        return JSONResponse({"agent": label})

    async def set_room_relay(self, request: Request) -> Response:
        """PUT opens a running room to other computers, DELETE closes it to them."""
        self.authorize(request)
        room = str(request.path_params["room"])
        on = request.method == "PUT"
        running = self._operations.rooms.running(room)
        if on and running is not None and running.local:
            _require_local(request)
        return JSONResponse(await self._operations.set_relay(room, on=on))

    async def agent_catalog(self, request: Request) -> Response:
        self.authorize(request)
        catalog = await self._agent.catalog()
        return Response(catalog.model_dump_json(by_alias=True), media_type="application/json")

    async def save_agent(self, request: Request) -> Response:
        self.authorize(request)
        body = await _body(request, SetAgent)
        try:
            self._agent.use(body.agent)
        except AgentSetupError as error:
            raise Problem(409, "agent_not_ready", str(error)) from error
        return Response(status_code=204)

    async def save_agent_key(self, request: Request) -> Response:
        self.authorize(request)
        body = await _body(request, AgentKey)
        try:
            self._agent.set_key(body.preset, body.key)
        except AgentSetupError as error:
            raise Problem(400, "bad_key", str(error)) from error
        return Response(status_code=204)

    async def forget_agent_key(self, request: Request) -> Response:
        self.authorize(request)
        try:
            self._agent.clear_key(str(request.path_params["preset"]))
        except AgentSetupError as error:
            raise Problem(404, "no_provider", str(error)) from error
        return Response(status_code=204)

    async def test_agent(self, request: Request) -> Response:
        self.authorize(request)
        body = await _body(request, AgentTest)
        try:
            message = await self._agent.test(body.choice, body.key)
        except AgentSetupError as error:
            raise Problem(409, "agent_failed", str(error)) from error
        return JSONResponse({"message": message})

    async def install_agent_part(self, request: Request) -> Response:
        self.authorize(request)
        body = await _body(request, AgentInstall)
        try:
            if body.tool is not None:
                await tools.install(body.tool)
            elif body.extra is not None:
                await extras.install(body.extra)
            else:
                raise Problem(400, "bad_request", "say which tool or extra to install")
        except (tools.ToolInstallError, extras.InstallError) as error:
            raise Problem(502, "install_failed", str(error)) from error
        return Response(status_code=204)

    async def sign_in_agent(self, request: Request) -> Response:
        self.authorize(request)
        body = await _body(request, AgentSignIn)
        spec = next(spec for spec in tools.SPECS if spec.id == body.tool)
        try:
            await self._terminal.run(spec.sign_in)
        except TerminalUnavailable as error:
            raise Problem(409, "no_terminal", str(error), command=spec.sign_in) from error
        return JSONResponse({"command": spec.sign_in})

    async def list_bridges(self, request: Request) -> Response:
        self.authorize(request)
        return JSONResponse({"providers": self._bridges.catalog()})

    async def save_bridge(self, request: Request) -> Response:
        self.authorize(request)
        body = await _body(request, BridgeSave)
        try:
            self._bridges.save(
                str(request.path_params["provider"]), body.values, enabled=body.enabled
            )
        except BridgeConfigError as error:
            raise Problem(400, "bad_bridge", str(error)) from error
        return Response(status_code=204)

    async def remove_bridge(self, request: Request) -> Response:
        self.authorize(request)
        try:
            self._bridges.remove(str(request.path_params["provider"]))
        except BridgeConfigError as error:
            raise Problem(404, "no_bridge", str(error)) from error
        return Response(status_code=204)

    async def test_bridge(self, request: Request) -> Response:
        self.authorize(request)
        body = await _body(request, BridgeTest)
        try:
            identity = await self._bridges.test(str(request.path_params["provider"]), body.values)
        except BridgeConfigError as error:
            raise Problem(400, "bad_bridge", str(error)) from error
        except PlatformError as error:
            raise Problem(409, "bridge_failed", str(error)) from error
        return JSONResponse({"identity": identity})

    async def renew_bridge_pairing(self, request: Request) -> Response:
        self.authorize(request)
        try:
            code = self._bridges.renew_pairing(str(request.path_params["provider"]))
        except BridgeConfigError as error:
            raise Problem(404, "no_bridge", str(error)) from error
        return JSONResponse({"pairing": code})

    async def unpair_bridge(self, request: Request) -> Response:
        self.authorize(request)
        try:
            self._bridges.unpair(
                str(request.path_params["provider"]), str(request.path_params["person"])
            )
        except BridgeConfigError as error:
            raise Problem(404, "no_bridge", str(error)) from error
        return Response(status_code=204)

    def _project_for(self, request: Request) -> Callable[[Path], dict[str, str]]:
        """A folder as the asker knows it: an id to start a room in it again, and its name. The
        person at this computer also gets the whole path; a page never does."""
        local = is_local(request.scope)

        def project(folder: Path) -> dict[str, str]:
            folder_id, path = self._folders.remember(folder)
            named = {"id": folder_id, "name": path.name}
            return {**named, "path": str(path)} if local else named

        return project

    async def list_sessions(self, request: Request) -> Response:
        """The sessions this computer keeps, newest first, to offer to continue."""
        self.authorize(request)
        sessions = await self._operations.sessions(
            project=self._project_for(request), detail=is_local(request.scope)
        )
        return JSONResponse({"sessions": sessions})

    async def resume_session(self, request: Request) -> Response:
        """Continue a saved session: the same history, in the folder it worked in. A body may
        share it in a channel from now on, its past included."""
        name = self.person(request)
        asked = await _body(request, Resume) if await request.body() else Resume()
        room, started = await self._operations.resume(
            str(request.path_params["room"]),
            name=name,
            here=is_local(request.scope),
            channel=asked.channel,
            audience=asked.audience,
            organization=asked.organization,
            relay_on_request=asked.relay_on_request,
        )
        return JSONResponse(room, 201 if started else 200)

    async def list_imports(self, request: Request) -> Response:
        """Other agents' sessions on this computer, to continue in Plural: `?folder=` an id of a
        folder chosen here, for all of those that worked in it; `?session=` one by its id."""
        _require_local(request)
        folder: Path | None = None
        if (folder_id := request.query_params.get("folder")) is not None:
            folder = self._folders.get(folder_id)
            if folder is None:
                raise Problem(400, "unknown_folder", "choose the folder again")
        found = await self._operations.imports(
            project=self._project_for(request),
            folder=folder,
            session=request.query_params.get("session"),
        )
        return JSONResponse({"sessions": found})

    async def open_import(self, request: Request) -> Response:
        """Continue one of them as a Plural session in the folder it worked in; a body may share
        it in a channel, or list it under an organization, as a new room is."""
        _require_local(request)
        name = self.person(request)
        asked = await _body(request, Resume) if await request.body() else Resume()
        room, started = await self._operations.open_import(
            str(request.path_params["session"]),
            name=name,
            channel=asked.channel,
            audience=asked.audience,
            organization=asked.organization,
            relay_on_request=asked.relay_on_request,
        )
        return JSONResponse(room, 201 if started else 200)

    async def list_rooms(self, request: Request) -> Response:
        self.authorize(request)
        rooms = await self._operations.running(project=self._project_for(request))
        return JSONResponse({"rooms": rooms})

    async def delete_session(self, request: Request) -> Response:
        """Removes a saved session and its history from this computer."""
        _require_local(request)
        await self._operations.delete_session(str(request.path_params["room"]))
        return Response(status_code=204)

    async def session_worktree(self, request: Request) -> Response:
        """How far a session's worktree is from its base; POST merges it, DELETE discards it.
        They change the person's repository: for the apps on this computer only."""
        _require_local(request)
        room = str(request.path_params["room"])
        if request.method == "POST":
            return JSONResponse(await self._operations.merge_worktree(room))
        if request.method == "DELETE":
            await self._operations.discard_worktree(room)
            return Response(status_code=204)
        return JSONResponse(await self._operations.worktree(room))

    async def session_review(self, request: Request) -> Response:
        """What a session's task would show the others; POST sends it to them. It pushes with the
        person's own sign-in: for the apps on this computer only."""
        _require_local(request)
        room = str(request.path_params["room"])
        if request.method == "GET":
            return JSONResponse(await self._tasks.outgoing(room))
        body = await _body(request, SendForReview)
        title = " ".join(body.title.split())
        sent = await self._tasks.send_for_review(
            room, files=body.files, title=title, text=body.text
        )
        return JSONResponse(sent)

    async def session_task_handover(self, request: Request) -> Response:
        """Gives the session's task to a colleague with the work so far (ADR 0063). It pushes with
        the person's own sign-in: for the apps on this computer only."""
        _require_local(request)
        body = await _body(request, HandOver)
        room = str(request.path_params["room"])
        return JSONResponse(
            await self._tasks.hand_over(
                room, files=body.files, note=body.note, to_account=body.to_account
            )
        )

    async def session_pull_request(self, request: Request) -> Response:
        """How the pull request of a session's task stands; what others wrote there is private to
        the person: for the apps on this computer only."""
        _require_local(request)
        return JSONResponse(await self._tasks.pull_request(str(request.path_params["room"])))

    async def session_failures(self, request: Request) -> Response:
        """The end of the logs of its failed checks."""
        _require_local(request)
        return JSONResponse(await self._tasks.failures(str(request.path_params["room"])))

    async def session_file(self, request: Request) -> Response:
        """`?path=` a file as text, for the app to show its host; PUT writes one of the session's
        folder back after the host changed it."""
        _require_local(request)
        if request.method == "PUT":
            asked = await _body(request, SaveFile)
            return JSONResponse(
                await self._operations.save_workspace_file(
                    str(request.path_params["room"]), asked.path, asked.text, asked.version
                )
            )
        found = await self._operations.workspace_file(
            str(request.path_params["room"]), request.query_params.get("path", "")
        )
        return JSONResponse(found)

    async def stop_room(self, request: Request) -> Response:
        self.authorize(request)
        await self._operations.stop(str(request.path_params["room"]))
        return Response(status_code=204)


def _hub_id(request: Request, name: str) -> str:
    """An id of the hub from the path: nothing in it can leave the path it is put in."""
    given = str(request.path_params[name])
    if TASK_ID.fullmatch(given) is None:
        raise Problem(400, "bad_request", f"that is not a {name}")
    return given


def _require_local(request: Request) -> None:
    if not is_local(request.scope):
        raise Problem(403, "local_only", "only the apps on this computer may do this")


async def _body[T: BaseModel](request: Request, model: type[T]) -> T:
    try:
        return model.model_validate(json.loads(await request.body()))
    except (ValueError, ValidationError) as error:
        raise Problem(400, "bad_request", "the request body is not valid") from error


def _guarded(
    handler: Callable[[Request], Awaitable[Response]],
) -> Callable[[Request], Awaitable[Response]]:
    async def run(request: Request) -> Response:
        try:
            return await handler(request)
        except Problem as problem:
            body: dict[str, Any] = {"code": problem.code, "message": str(problem), **problem.extra}
            return JSONResponse({"error": body}, problem.status)

    return run


def create_app(
    accounts: AccountStore,
    key: AccountsKey,
    *,
    port: int = DEFAULT_PORT,
    origins: tuple[str, ...] = DEFAULT_ORIGINS,
    folders: Folders | None = None,
    github: GitHub | None = None,
    rooms: Rooms | None = None,
    agent: AgentSetup | None = None,
    terminal: Terminal | None = None,
    bridges: BridgeService | None = None,
    clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    confirm: Confirm | None = None,
    remote_poll_s: float = POLL_S,
) -> Starlette:
    rooms = rooms or Rooms()
    state = accounts.path.parent
    agent = agent or AgentSetup(HostSettings().state_dir)
    folders = folders or Folders()
    confirm = confirm or SystemConfirm()
    operations = Operations(state, rooms, agent, HubClient(accounts))
    bridges = bridges or BridgeService(
        HostSettings().state_dir,
        rooms=lambda: running_rooms(HostSettings().state_dir),
        client=ClientInfo(kind="daemon", version=__version__),
    )
    daemon = Daemon(
        accounts,
        key,
        folders,
        operations,
        terminal or SystemTerminal(),
        bridges,
        github or GitHub(),
    )
    remote_store = RemoteStore(state, clock=clock)
    with suppress(RemoteStoreError):
        remote_store.date_devices()

    def relay() -> str:
        # The relay rooms are told to use (PLURAL_RELAY_URL) is the one remote control uses too.
        return HostSettings().relay_url or DEFAULT_RELAY_URL

    def owner() -> str:
        linked = linked_account(accounts)
        return linked[1].split("@")[0] if linked else "host"

    link = RemoteLink(
        store=remote_store,
        operations=operations,
        confirm=confirm,
        signer=accounts.signer,
        certificate=accounts.certificate,
        relay=relay,
        owner=owner,
        poll_s=remote_poll_s,
    )
    remote = RemoteRoutes(
        store=remote_store,
        folders=folders,
        confirm=confirm,
        link=link,
        signer=accounts.signer,
        relay=relay,
        authorize=daemon.authorize_account,
    )

    @asynccontextmanager
    async def lifespan(_: Starlette) -> AsyncGenerator[None]:
        key.start()
        bridges.start()
        await rooms.prewarm()
        remote_link = asyncio.create_task(link.serve())
        try:
            yield
        finally:
            remote_link.cancel()
            with suppress(asyncio.CancelledError):
                await remote_link
            await bridges.stop()
            await rooms.close()
            await key.stop()

    return Starlette(
        middleware=[Middleware(LoopbackGuard, port=port, origins=origins)],
        routes=[
            Route("/v1/status", _guarded(daemon.status)),
            Route("/v1/account", _guarded(daemon.account)),
            Route("/v1/folders/pick", _guarded(daemon.pick_folder), methods=["POST"]),
            Route("/v1/folders", _guarded(daemon.register_folder), methods=["POST"]),
            Route("/v1/github/repos", _guarded(daemon.github_repos)),
            Route("/v1/github/clone", _guarded(daemon.clone_repo), methods=["POST"]),
            Route("/v1/sessions", _guarded(daemon.list_sessions)),
            Route("/v1/sessions/{room}", _guarded(daemon.delete_session), methods=["DELETE"]),
            Route("/v1/sessions/{room}/resume", _guarded(daemon.resume_session), methods=["POST"]),
            Route(
                "/v1/sessions/{room}/file", _guarded(daemon.session_file), methods=["GET", "PUT"]
            ),
            Route(
                "/v1/sessions/{room}/worktree",
                _guarded(daemon.session_worktree),
                methods=["GET", "POST", "DELETE"],
            ),
            Route(
                "/v1/sessions/{room}/review",
                _guarded(daemon.session_review),
                methods=["GET", "POST"],
            ),
            Route(
                "/v1/sessions/{room}/task-handover",
                _guarded(daemon.session_task_handover),
                methods=["POST"],
            ),
            Route(
                "/v1/sessions/{room}/pull-request",
                _guarded(daemon.session_pull_request),
            ),
            Route(
                "/v1/sessions/{room}/pull-request/failures",
                _guarded(daemon.session_failures),
            ),
            Route("/v1/imports", _guarded(daemon.list_imports)),
            Route("/v1/imports/{session}/open", _guarded(daemon.open_import), methods=["POST"]),
            Route("/v1/rooms", _guarded(daemon.list_rooms)),
            Route("/v1/rooms", _guarded(daemon.start_room), methods=["POST"]),
            Route("/v1/channels/{channel}/watches", _guarded(daemon.watch_events), methods=["PUT"]),
            Route(
                "/v1/channels/{channel}/watches/{watch}",
                _guarded(daemon.unwatch_events),
                methods=["DELETE"],
            ),
            Route("/v1/tasks/{task}/take", _guarded(daemon.take_task), methods=["POST"]),
            Route("/v1/tasks/{task}/change", _guarded(daemon.task_change), methods=["POST"]),
            Route("/v1/tasks/{task}/remarks", _guarded(daemon.task_remarks), methods=["POST"]),
            Route("/v1/rooms/takeover", _guarded(daemon.take_over_room), methods=["POST"]),
            Route("/v1/rooms/{room}", _guarded(daemon.stop_room), methods=["DELETE"]),
            Route("/v1/rooms/{room}/agent", _guarded(daemon.set_room_agent), methods=["PUT"]),
            Route(
                "/v1/rooms/{room}/relay",
                _guarded(daemon.set_room_relay),
                methods=["PUT", "DELETE"],
            ),
            Route("/v1/hub/{path:path}", _guarded(daemon.hub), methods=hub_routes.METHODS),
            Route("/v1/bridges", _guarded(daemon.list_bridges)),
            Route("/v1/bridges/{provider}", _guarded(daemon.save_bridge), methods=["PUT"]),
            Route("/v1/bridges/{provider}", _guarded(daemon.remove_bridge), methods=["DELETE"]),
            Route("/v1/bridges/{provider}/test", _guarded(daemon.test_bridge), methods=["POST"]),
            Route(
                "/v1/bridges/{provider}/pairing",
                _guarded(daemon.renew_bridge_pairing),
                methods=["POST"],
            ),
            Route(
                "/v1/bridges/{provider}/owners/{person}",
                _guarded(daemon.unpair_bridge),
                methods=["DELETE"],
            ),
            Route("/v1/agent", _guarded(daemon.agent_catalog)),
            Route("/v1/agent", _guarded(daemon.save_agent), methods=["PUT"]),
            Route("/v1/agent/key", _guarded(daemon.save_agent_key), methods=["PUT"]),
            Route("/v1/agent/key/{preset}", _guarded(daemon.forget_agent_key), methods=["DELETE"]),
            Route("/v1/agent/test", _guarded(daemon.test_agent), methods=["POST"]),
            Route("/v1/agent/install", _guarded(daemon.install_agent_part), methods=["POST"]),
            Route("/v1/agent/sign-in", _guarded(daemon.sign_in_agent), methods=["POST"]),
            *remote.routes(_guarded),
        ],
        lifespan=lifespan,
    )
