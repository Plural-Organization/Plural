import asyncio
import json
import os
import secrets
import sqlite3
from collections.abc import Callable, Iterable
from contextlib import AsyncExitStack
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Protocol, cast

import structlog

from plural.agent.context.context import ContextBuilder, Environment
from plural.agent.context.telemetry import RequestDump
from plural.agent.diagnostics import Diagnostics
from plural.agent.loop.loop import AgentLoop, LoopLimits
from plural.agent.mcp import BROWSER_IDLE_S, BROWSER_SERVER, McpHub, browser_spec
from plural.agent.media import own_text
from plural.agent.providers.base import LLMProvider
from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.sandbox.seatbelt import build_box
from plural.agent.skills import SkillLibrary
from plural.agent.subagents import AgentLibrary
from plural.agent.tools.base import FileLocks, ToolCtx
from plural.agent.tools.core.bash import Shells, read_login_path
from plural.agent.tools.core.discovery import ToolSearchTool
from plural.agent.tools.core.skill import SkillTool
from plural.agent.tools.extra.agent import AgentTool
from plural.agent.tools.extra.app_open import OpenInPluralTool
from plural.agent.tools.extra.board import board_tools
from plural.agent.tools.extra.browser import browser_tools
from plural.agent.tools.extra.channel_chat import ChannelReadTool
from plural.agent.tools.extra.colleagues import AskColleagueTool
from plural.agent.tools.extra.mcp_add import McpAddTool
from plural.agent.tools.extra.memory import ProjectMemory, RememberTool
from plural.agent.tools.extra.org_context import (
    ContextProposeTool,
    ContextReadTool,
    ContextSearchTool,
)
from plural.agent.tools.extra.own_inbox import InboxAnswerTool, InboxListTool
from plural.agent.tools.extra.people import AskUserTool, TeammateTool
from plural.agent.tools.extra.preview import PreviewTool
from plural.agent.tools.extra.search import Searcher, WebSearchSlot
from plural.agent.tools.extra.sessions import AskSessionTool
from plural.agent.tools.extra.skills import skill_tools
from plural.agent.tools.extra.steps import StepsTool
from plural.agent.tools.extra.team_acts import ChannelSendTool, FileNoteTool, TaskChangeTool
from plural.agent.tools.extra.team_files import (
    FileListTool,
    FileReadTool,
    FileSaveTool,
    FileSendTool,
)
from plural.agent.tools.extra.team_tasks import (
    TaskAttachTool,
    TaskCreateTool,
    TaskDeclineTool,
    TaskHandOverTool,
    TaskListTool,
)
from plural.agent.tools.registry import Exposure, ToolRegistry, builtin_tools
from plural.core.errors import Conflict
from plural.core.policy.engine import Policy
from plural.daemon import worktrees
from plural.daemon.confirm import SystemConfirm
from plural.host.account import AccountError, AccountStore
from plural.host.actor import SessionActor
from plural.host.agent_run import AgentRun
from plural.host.app_desk import AppWindow
from plural.host.approval_registry import ApprovalRegistry
from plural.host.attachments import AttachmentVault
from plural.host.board_desk import InboxDesk, InboxPreview
from plural.host.briefing import BriefingService
from plural.host.browser_desk import AppBrowser
from plural.host.channel_chat import Briefs, ChannelChat
from plural.host.chat_import import ChatDesk
from plural.host.colleagues import HubColleagues
from plural.host.config import DEFAULT_ACCOUNTS_URL, HostSettings
from plural.host.connectors import RoomConnectors
from plural.host.extras import extra_for
from plural.host.follow import Follower
from plural.host.gateway import Gateway
from plural.host.handover import SHARED_IN_CHANNEL, HandedAway, HandoverDesk
from plural.host.hub import HubClient, HubPresence, open_hub_presence
from plural.host.hub_admission import HubAdmission, account_of
from plural.host.hub_skills import HubSkills
from plural.host.inbox import (
    HostDisplaced,
    HubQuestion,
    HubQuestionGone,
    Inbox,
    McpUpdated,
    RelayStateChanged,
    ShellsChanged,
    SkillsUpdated,
    StepsShown,
)
from plural.host.invites import InviteBook, RoomAddress, RoomLink, kept_watching
from plural.host.jobs import ended_note
from plural.host.ledger import ChangeLedger
from plural.host.mcp_link import McpLink, import_address, load_or_create_secret
from plural.host.naming import SessionNamer
from plural.host.open_work import steps_left, still_open
from plural.host.org_context import OrgContext
from plural.host.org_sessions import OrgSessions
from plural.host.own_inbox import HubInbox
from plural.host.people_desk import InboxPeople
from plural.host.plugins import PluginHost
from plural.host.policy_gate import HostPolicyGate
from plural.host.providers import (
    ConfigError,
    build_provider,
    extra_missing,
    provider_secrets,
    resolve_api_key,
)
from plural.host.publisher import Publisher
from plural.host.repo import git_branch, repo_facts
from plural.host.room_questions import RoomQuestions
from plural.host.routing import build_helper
from plural.host.system import SystemClock, UlidGenerator, wait_until
from plural.host.team_acts import HubActs
from plural.host.team_files import HubFiles
from plural.host.team_tasks import HubTasks
from plural.host.transport.direct import DirectTransport
from plural.host.transport.relay_link import RelayLink
from plural.host.transport.relay_switch import RelaySwitch
from plural.host.transport.sealing import SUCCESSIONS, HostSeal
from plural.host.undo import FileUndo
from plural.importers import Imported, ImportNotFound, bring_in
from plural.protocol.commands import BriefingImport
from plural.protocol.events import HostHandedOver, PromptAccepted
from plural.protocol.hub import RoomQuestion
from plural.protocol.models import HOST_PARTICIPANT_ID, Participant, Role
from plural.security.accounts_key import AccountsKey
from plural.security.keys import load_or_create_host_key
from plural.security.private import private_dir
from plural.security.secrets import Redactor
from plural.security.tokens import TokenSigner
from plural.storage.checkpoints import checkpoints_dir
from plural.storage.imports import mask_imported
from plural.storage.session_lock import SessionBusy, SessionLock
from plural.storage.sessions import (
    HUB_CHANNEL,
    KEPT_HERE,
    ORGANIZATION,
    RELAY,
    WATCHING,
)
from plural.storage.sqlite_store import SqliteEventStore

log = structlog.get_logger(__name__)

# How long turning the relay on waits for it to take the room in.
RELAY_ANSWER_S = 10.0


class Closable(Protocol):
    async def close(self) -> None: ...


@dataclass(slots=True)
class Host:
    room: str
    actor: SessionActor
    inbox: Inbox
    # The way in on this computer, always open, and the one from other computers (ADR 0038).
    local: DirectTransport
    relay: RelaySwitch
    store: SqliteEventStore
    agent_run: AgentRun
    invites: InviteBook
    room_link: RoomLink
    host_token: str
    # A fresh token for the host's own links, made before `host_token` runs out.
    renew_host_token: Callable[[], str]
    # How often that is done: half the life of a token.
    renew_every_s: float
    # Where the room is reached now: at the relay while that is on, else at `local_url`. Its links
    # are made from the same object, so they move with it.
    address: RoomAddress
    local_url: str
    handover: HandoverDesk
    mcp: McpHub | None = None
    web_search: WebSearchSlot | None = None
    import_url: str | None = None
    chat_link: McpLink | None = None
    plugins: PluginHost | None = None
    # How a shared room is shown on the hub; None for a private one.
    shown: HubPresence | None = None
    # The pinned pages of the room's organization and channel, kept fresh; None for a private room.
    org_context: OrgContext | None = None
    # The newest messages of the room's channel, kept fresh; None for a private room.
    channel_chat: ChannelChat | None = None
    # The room's connector tools, kept fresh; None for a private room.
    connectors: RoomConnectors | None = None
    # The room's skills from the hub, written to its skills folder; None for a private room.
    hub_skills: HubSkills | None = None
    # Plural's questions from the team's chat (ADR 0033); None for a private room.
    room_questions: RoomQuestions | None = None
    lock: SessionLock | None = None
    code_mode: Closable | None = None
    # What the agent left running in the background: it ends with the session.
    shells: Shells | None = None
    # The checkers that read what the agent edits; None where they cannot be kept in a box.
    diagnostics: Diagnostics | None = None
    # Set when the relay gave this host's room to another host (ADR 0019).
    displaced: asyncio.Event = field(default_factory=asyncio.Event)
    # Said once the relay has taken this host in, for whoever must not look for it before.
    announce: Callable[[], None] | None = None
    # Said when `url` changed, for whoever wrote the links down.
    moved: Callable[[], None] | None = None
    _switching: asyncio.Lock = field(default_factory=asyncio.Lock)

    @property
    def host_link(self) -> str:
        return self.address.link(token=self.host_token)

    @property
    def url(self) -> str:
        return self.address.url

    @property
    def local_link(self) -> str:
        """The host's own way in, which never leaves this computer."""
        return RoomAddress(self.local_url, self.address.host_key).link(token=self.host_token)

    async def go_online(self, relay_url: str) -> None:
        """Opens the room to other computers through the relay. The room goes on as it was; when the
        relay does not take it in, it stays on this computer and the reason is raised."""
        async with self._switching:
            if self.relay.link is not None:
                return
            self._require_movable()
            link = self.relay.turn_on(relay_url)
            try:
                await asyncio.wait_for(link.settled(), RELAY_ANSWER_S)
            except TimeoutError:
                await self.relay.turn_off()
                raise Conflict(link.problem or "the relay does not answer, try again") from None
            except BaseException:
                await self.relay.turn_off()
                raise
            await self.store.set_meta(RELAY, "on")
            self._move(f"{relay_url.rstrip('/')}/{self.room}")

    async def go_offline(self) -> None:
        """Closes the room to other computers: everyone who came through the relay is let go."""
        async with self._switching:
            if self.relay.link is None:
                return
            self._require_movable()
            await self.store.set_meta(RELAY, "off")
            self._move(self.local_url)
            await self.relay.turn_off()

    def _require_movable(self) -> None:
        if self.shown is not None and self.shown.channel is not None:
            raise Conflict(SHARED_IN_CHANNEL)
        if self.handover.frozen:
            raise Conflict("this room is being handed over")

    def _move(self, url: str) -> None:
        self.address.url = url
        if self.moved is not None:
            self.moved()

    async def serve(self) -> None:
        try:
            async with asyncio.TaskGroup() as group:
                group.create_task(self.actor.run(), name="actor")
                group.create_task(self.local.serve(self.inbox), name="local")
                group.create_task(self.relay.serve(self.inbox), name="relay_switch")
                group.create_task(self._leave_when_displaced(), name="displaced")
                group.create_task(self._renew_host_token(), name="host_token")
                if self.announce is not None and self.relay.link is not None:
                    group.create_task(
                        self._announce_when_taken_in(self.relay.link), name="announce"
                    )
                if self.chat_link is not None:
                    group.create_task(self.chat_link.serve(), name="mcp_link")
                if self.org_context is not None:
                    group.create_task(self.org_context.run(), name="org_context")
                if self.channel_chat is not None:
                    group.create_task(self.channel_chat.run(), name="channel_chat")
                if self.connectors is not None:
                    group.create_task(self.connectors.run(), name="connectors")
                if self.hub_skills is not None:
                    group.create_task(self.hub_skills.run(), name="hub_skills")
                if self.room_questions is not None:
                    group.create_task(self.room_questions.run(), name="room_questions")
        except* HandedAway:
            raise HandedAway(f"the room {self.room} is another host's now") from None

    async def _renew_host_token(self) -> None:
        """The host's links carry a token that runs out like any other; whoever wrote them down
        (the running-room file, the daemon) is told the new ones."""
        clock = SystemClock()
        while True:
            await wait_until(clock, clock.now() + timedelta(seconds=self.renew_every_s))
            self.host_token = self.renew_host_token()
            if self.moved is not None:
                self.moved()

    async def _announce_when_taken_in(self, transport: RelayLink) -> None:
        await transport.settled()
        if self.announce is not None:
            self.announce()

    async def _leave_when_displaced(self) -> None:
        await self.displaced.wait()
        raise HandedAway

    async def close(self) -> None:
        self.local.close()
        # Before what its tools use.
        await self.agent_run.close()
        if self.mcp is not None:
            await self.mcp.close()
        if self.shells is not None:
            await self.shells.close()
        if self.code_mode is not None:
            await self.code_mode.close()
        if self.diagnostics is not None:
            await self.diagnostics.close()
        await self.store.close()
        if self.lock is not None:
            self.lock.release()


async def _repo_id(root: Path) -> str | None:
    return (await repo_facts(root)).repo_id


async def _task_of(store: SqliteEventStore) -> str | None:
    """The team's task a session was started for: its first prompt says so."""
    for record in await store.read():
        if isinstance(record.event, PromptAccepted):
            return None if record.event.task is None else record.event.task.id
    return None


async def _code_mode(tools: ToolRegistry) -> Closable:
    """Fold the file tools into `run_code`. Code mode is always on: the agent has no other way
    to read and change files."""
    # The sandbox may be missing, or half there (a bundle without its compiled parts): both
    # show as an ImportError, at import or when the toolset starts.
    try:
        from plural.agent.providers.code_mode import FOLDED, CodeMode

        code_mode = CodeMode(tools)
        await code_mode.start()
    except ImportError as error:
        raise ConfigError(
            "the code mode sandbox is missing from this install: install Plural again"
        ) from error
    tools.fold(FOLDED)
    tools.add_source(code_mode)
    return code_mode


def build_web_search(
    settings: HostSettings, api_key: str | None, provider: LLMProvider
) -> Searcher | None:
    """Search through the session provider's own search engine, when it has one."""
    if not settings.web_search or settings.base_url is not None:
        return None
    provider_name = settings.resolved_provider()
    extra = extra_for(provider_name)
    if extra is None:
        return None
    try:
        from plural.agent.providers.api.anthropic import adapter as anthropic_api
        from plural.agent.providers.web_search import (
            anthropic_search,
            openai_search,
            web_search_tool,
        )
    except ModuleNotFoundError as error:
        extra_missing(extra, error)
    place = {
        "city": settings.web_search_city,
        "region": settings.web_search_region,
        "country": settings.web_search_country,
        "timezone": settings.web_search_timezone,
    }
    tool = web_search_tool(
        context_size=settings.web_search_context_size,
        max_uses=settings.web_search_max_uses,
        allowed_domains=settings.web_search_allowed_domains,
        blocked_domains=settings.web_search_blocked_domains,
        location={key: value for key, value in place.items() if value},
    )
    family = provider_name
    chosen, _, named = (settings.web_search_model or "").rpartition(":")
    model = named if chosen == family else settings.model
    match provider_name:
        case "anthropic" if api_key:
            return anthropic_search(model or anthropic_api.DEFAULT_MODEL, api_key, tool)
        case "openai" if api_key and model:
            return openai_search(model, api_key, tool)
        case _:
            return None


async def remember_session(
    store: SqliteEventStore,
    workspace: Path,
    settings: HostSettings,
    now: datetime,
) -> None:
    await store.set_meta("workspace", str(workspace))
    await store.set_meta("host_name", settings.host_name)
    if await store.meta("created_at") is None:
        # Said once: a session continued for one task without the relay is not kept here for good.
        await store.set_meta(KEPT_HERE, "0" if settings.relay_url else "1")
        await store.set_meta("created_at", now.isoformat())
    if settings.title:
        await store.set_meta("title", settings.title)
    if settings.organization:
        await store.set_meta(ORGANIZATION, settings.organization)


async def build_host(settings: HostSettings, *, provider: LLMProvider | None = None) -> Host:
    room = settings.room or UlidGenerator().new("r_")
    # Tasks started from here on copy this context, so every log line names the room.
    structlog.contextvars.bind_contextvars(room=room)
    try:
        workspace = await asyncio.to_thread(Workspace.at, settings.workspace)
    except FileNotFoundError as error:
        raise ConfigError(f"the workspace {settings.workspace} does not exist") from error
    imported = await _foreign(settings)
    # The host key, the keys and every session live here: closed to other users on this computer,
    # whatever made the folder before (an older version, a client, a restored backup).
    await asyncio.to_thread(private_dir, settings.state_dir)
    database = settings.state_dir / "sessions" / f"{room}.db"
    try:
        lock = await asyncio.to_thread(SessionLock.take, database)
    except SessionBusy as error:
        raise ConfigError(
            f"session {room} is already running on this computer: join it, or stop that host first"
        ) from error
    store: SqliteEventStore | None = None
    started = AsyncExitStack()
    try:
        try:
            store = await SqliteEventStore.open(database)
        except sqlite3.Error as error:
            raise ConfigError(f"the session's file {database} cannot be opened: {error}") from error
        host = await _assemble(settings, provider, room, workspace, store, started, imported)
    except BaseException:
        # What was already running would outlive a host that is cut off while it is put together.
        await started.aclose()
        # The store's thread would keep a host that failed to start from exiting.
        if store is not None:
            await store.close()
        lock.release()
        raise
    host.lock = lock
    return host


def _saved_keys(state_dir: Path) -> Iterable[str]:
    # Imported here: the agent setup is built on the host, down to this module.
    from plural.agent_setup.store import AgentStore

    return AgentStore(state_dir).keys().values()


async def _foreign(settings: HostSettings) -> BriefingImport | None:
    """The session of another agent this one starts from, when --import asked for one."""
    if settings.import_from is None:
        return None
    try:
        found: Imported = await asyncio.to_thread(
            bring_in, settings.import_from, settings.workspace
        )
    except ImportNotFound as error:
        raise ConfigError(str(error)) from error
    return BriefingImport(source=found.source, as_of_seq=found.as_of, text=found.text)


async def _assemble(
    settings: HostSettings,
    provider: LLMProvider | None,
    room: str,
    workspace: Workspace,
    store: SqliteEventStore,
    started: AsyncExitStack,
    imported: BriefingImport | None = None,
) -> Host:
    api_key = resolve_api_key(settings, os.environ)
    ids, clock = UlidGenerator(), SystemClock()
    helper = build_helper(settings) if provider is None else None
    state_dir = settings.state_dir
    signer = TokenSigner(await asyncio.to_thread(load_or_create_host_key, state_dir / "host_key"))
    await remember_session(store, workspace.root, settings, clock.now())
    inbox = Inbox()
    shared = bool(settings.channel or await store.meta(HUB_CHANNEL))
    # A room shown in a channel also gets its organization's skills, written here (ADR 0031).
    skills = SkillLibrary(
        project=workspace.root,
        home=Path.home(),
        hub=state_dir / "team-skills" / room if shared else None,
        switches=state_dir / "skills_on.json",
    )
    read_login_path()
    box = await asyncio.to_thread(build_box, workspace.root)
    # A checker runs the project's own code, so only in the box.
    diagnostics = (
        Diagnostics(workspace.root, box) if box is not None and settings.diagnostics else None
    )
    shells = Shells()
    shells.on_change = lambda: inbox.put(ShellsChanged())
    tools = builtin_tools(shells)
    agent = provider or build_provider(settings, api_key)
    web_search = WebSearchSlot()
    web_search.use(build_web_search(settings, api_key, agent))
    tools.add_source(web_search, exposure=Exposure.DEFERRED)
    # The skills prompt tells the model to load an installed skill, so `skill` is core.
    tools.register(SkillTool(skills))
    for tool in skill_tools(skills, lambda: inbox.put(SkillsUpdated())):
        tools.register(tool, exposure=Exposure.DEFERRED)
    mcp = McpHub(
        workspace=workspace.root,
        home=Path.home(),
        logs=state_dir / "logs",
        cache=state_dir / "mcp-tools.json",
        approvals=state_dir / "mcp-approved.json",
        on_change=lambda: inbox.put(McpUpdated()),
        builtin=(
            {BROWSER_SERVER: browser_spec(settings.browser, state_dir / "browser")}
            if settings.browser not in {"", "off"}
            else None
        ),
        # Only a Chrome of its own: one attached over CDP is the person's, and stays as it is.
        idle={BROWSER_SERVER: BROWSER_IDLE_S} if settings.browser == "launch" else None,
    )
    tools.add_source(mcp, exposure=Exposure.DEFERRED)
    tools.register(McpAddTool(mcp), exposure=Exposure.DEFERRED)
    started.push_async_callback(mcp.close)
    mcp.start()
    redactor = Redactor.from_environment(
        os.environ,
        extra=(
            *provider_secrets(settings, api_key),
            *(helper.secrets if helper else ()),
            *mcp.secrets(),
            *_saved_keys(state_dir),
        ),
    )
    if await mask_imported(store, redactor) and settings.title:
        # A resumed session is named as it was called until now.
        settings = settings.model_copy(update={"title": await store.meta("title")})
    plugins = PluginHost(
        state_dir / "plugins",
        workspace=workspace.root,
        inbox=inbox,
        reserved_tools=tools.registered,
        builtin_tool=tools.builtin,
        hide_tools=tools.hide,
        mcp=mcp,
    )
    tools.add_source(plugins.tools_source(Exposure.CORE))
    tools.add_source(plugins.tools_source(Exposure.DEFERRED), exposure=Exposure.DEFERRED)
    registry = ApprovalRegistry()
    gate = HostPolicyGate(
        policy=Policy(guest_run_tokens=settings.guest_run_tokens),
        workspace=workspace.root,
        registry=registry,
        inbox=inbox,
        ids=ids,
        clock=clock,
        timeout_s=settings.approval_timeout_s,
        rejection_limit=settings.rejection_limit,
        guard=plugins.guard_tool,
    )
    environment = Environment(
        workspace=workspace.root,
        today=clock.now().astimezone().date(),
        git_branch=await git_branch(workspace.root),
    )
    agents = AgentLibrary(project=workspace.root, home=Path.home())
    await asyncio.to_thread(agents.refresh)
    delegate = AgentTool(
        library=agents, tools=tools, gate=gate, environment=environment, ids=ids, shells=shells
    )
    tools.register(delegate, exposure=Exposure.DEFERRED)
    desk = InboxDesk(inbox)
    for tool in board_tools(desk):
        tools.register(tool, exposure=Exposure.DEFERRED)
    tools.register(PreviewTool(InboxPreview(inbox)))
    # The app's pages, where the agent tries what it built (ADR 0065).
    for tool in browser_tools(AppBrowser(inbox, ids)):
        tools.register(tool, exposure=Exposure.DEFERRED)
    steps_tool = StepsTool(lambda steps: inbox.put(StepsShown(steps)))
    tools.register(steps_tool)
    memory = ProjectMemory(settings.notes_in or workspace.root)
    tools.register(RememberTool(memory))
    people = InboxPeople(inbox)
    tools.register(AskUserTool(people))
    tools.register(TeammateTool(people))
    hub_client = HubClient(AccountStore(state_dir))
    # A colleague's inbox, found among the account's organizations; a private room is not named.
    tools.register(
        AskColleagueTool(HubColleagues(hub_client), room if shared else None),
        exposure=Exposure.DEFERRED,
    )
    # The tasks of any channel of the account's organizations, from a private room too (ADR 0057).
    team_tasks = HubTasks(
        hub_client,
        lambda: _repo_id(workspace.root),
        own=lambda: _task_of(store),
        worktree=lambda: worktrees.of(state_dir, workspace.root),
        me=lambda: (hub_client.account or "").partition(" ")[0] or None,
    )
    # Signed in, the agent sees `task_create` at once: a person names a channel and expects it.
    signed_in = await asyncio.to_thread(lambda: hub_client.account) is not None
    tools.register(
        TaskCreateTool(team_tasks, redactor.redact),
        exposure=Exposure.CORE if signed_in else Exposure.DEFERRED,
    )
    tools.register(TaskAttachTool(team_tasks, redactor.redact), exposure=Exposure.DEFERRED)
    # Said in a word, "give this to Aliya", in the session that works on it.
    # The room is made before its first prompt, so the worktree says whether it is a task's.
    held = await asyncio.to_thread(worktrees.of, state_dir, workspace.root)
    has_task = signed_in and held is not None and held.task != ""
    tools.register(
        TaskHandOverTool(team_tasks, redactor.redact),
        exposure=Exposure.CORE if has_task else Exposure.DEFERRED,
    )
    tools.register(TaskDeclineTool(team_tasks), exposure=Exposure.DEFERRED)
    tools.register(TaskListTool(team_tasks), exposure=Exposure.DEFERRED)
    # ...and their files (ADR 0062): a person points at one as they do at a task.
    team_files = HubFiles(hub_client, room=room)
    near = Exposure.CORE if signed_in else Exposure.DEFERRED
    tools.register(FileReadTool(team_files), exposure=near)
    tools.register(FileSendTool(team_files, redactor.redact), exposure=near)
    tools.register(FileListTool(team_files), exposure=Exposure.DEFERRED)
    tools.register(FileSaveTool(team_files), exposure=Exposure.DEFERRED)
    # What else a person does in Plural, by asking for it in their own words (ADR 0064).
    team_acts = HubActs(hub_client, lambda: _repo_id(workspace.root), own=lambda: _task_of(store))
    window = AppWindow(inbox, team_acts, workspace, lambda: _task_of(store))
    tools.register(OpenInPluralTool(window))
    for tool in (TaskChangeTool(team_acts), FileNoteTool(team_acts), ChannelSendTool(team_acts)):
        tools.register(tool, exposure=Exposure.DEFERRED)
    own_inbox = HubInbox(hub_client, lambda: actor.state)
    for tool in (InboxListTool(own_inbox), InboxAnswerTool(own_inbox)):
        tools.register(tool, exposure=Exposure.DEFERRED)
    # A room shown in a channel reads what its organization and channel wrote down (ADR 0027).
    org_context = OrgContext(hub_client, room=room) if shared else None
    # ...and the team chat of that channel, so a short request can be read in its light.
    channel_chat = (
        ChannelChat(hub_client, organization=org_context.organization)
        if org_context is not None
        else None
    )

    async def skills_changed() -> None:
        await skills.refresh()
        inbox.put(SkillsUpdated())

    async def hub_asked(question: RoomQuestion) -> None:
        inbox.put(HubQuestion(question))

    async def hub_gone(question_id: str) -> None:
        inbox.put(HubQuestionGone(question_id))

    room_questions = (
        RoomQuestions(hub_client, room, hub_asked, on_gone=hub_gone) if shared else None
    )
    hub_skills = (
        HubSkills(hub_client, room, state_dir / "team-skills" / room, on_change=skills_changed)
        if shared
        else None
    )
    # Its channel's connectors, and the personal ones of who is in it, through the hub (ADR 0030).
    connectors = (
        RoomConnectors(
            hub_client,
            room,
            people=lambda: (
                account
                for participant in actor.state.participants.values()
                if participant.connected and (account := account_of(participant.id))
            ),
            on_change=lambda: inbox.put(McpUpdated()),
        )
        if org_context is not None
        else None
    )
    if connectors is not None:
        tools.add_source(connectors, exposure=Exposure.DEFERRED)
    if org_context is not None:
        tools.register(ContextSearchTool(org_context))
        tools.register(ContextReadTool(org_context))
        tools.register(ContextProposeTool(org_context))
    if channel_chat is not None:
        # Core like the context tools: the agent should not have to find them first.
        tools.register(ChannelReadTool(channel_chat))
    # A room shown in a channel asks the other rooms of its organization (ADR 0032).
    org_sessions = (
        OrgSessions(hub_client, room=room, repo=lambda: settings.workspace.name) if shared else None
    )
    if org_sessions is not None:
        tools.register(AskSessionTool(org_sessions))
    tools.register(ToolSearchTool(tools))
    code_mode = await _code_mode(tools)
    started.push_async_callback(code_mode.close)
    tools.pin(name.strip() for name in settings.pinned_tools.split(",") if name.strip())
    locks = FileLocks()
    undo = FileUndo(checkpoints_dir(state_dir, room), workspace=workspace, locks=locks)
    tool_ctx = ToolCtx(
        workspace=workspace,
        backend=LocalBackend(),
        box=None if box is None else LocalBackend(box),
        locks=locks,
        keep=undo.keep,
    )
    if diagnostics is not None:
        tool_ctx = replace(tool_ctx, problems=diagnostics.after_edit)
    loop = AgentLoop(
        provider=agent,
        helper=helper.provider if helper else None,
        tools=tools,
        gate=gate,
        context=ContextBuilder(
            environment=environment,
            project_notes=await _project_notes(workspace),
            memory=memory,
            skills=skills,
            agents=agents,
            plugins=plugins,
            org=Briefs(org_context, channel_chat) if org_context is not None else None,
            tool_rules=tools.guidelines(),
        ),
        tool_ctx=tool_ctx,
        ids=ids,
        hooks=plugins,
        dump=RequestDump(state_dir / "logs" / "requests" / room)
        if settings.dump_requests
        else None,
        limits=LoopLimits(
            first_token_timeout_s=settings.first_token_timeout_s,
            idle_timeout_s=settings.idle_timeout_s,
            context_window=settings.context_window,
            compact_reserve=settings.compact_reserve,
            keep_recent=settings.compact_keep,
            compact_at=settings.compact_at,
        ),
        still_open=lambda: still_open(actor.state),
        # The tool knows its list before the room does; after a restart only the room has it.
        steps_left=lambda: steps_left(
            actor.state.steps if steps_tool.shown is None else steps_tool.shown
        ),
        ended_behind=lambda run: redactor.redact(ended_note(shells.take_ended(run))),
    )
    delegate.attach(lambda: loop)
    log.info("agent.models", main=settings.agent_label(), fast=helper.label if helper else "")
    previous_hosts = await _meta_json(store, "previous_hosts")
    issued = await _meta_json(store, "issued_tokens")
    pending = await _meta_json(store, "handover_pending")
    handed_over = HostHandedOver.model_validate(pending) if pending else None
    displaced = asyncio.Event()
    seal = HostSeal(room=room, signer=signer, successions=await _meta_names(store, SUCCESSIONS))
    if settings.relay_url:
        local = DirectTransport.on_loopback(seal)
        local_url = f"{local.url}/{room}"
    else:
        local = DirectTransport(host=settings.bind_host, port=settings.port, seal=seal)
        local_url = settings.room_url(room)
    address = RoomAddress(
        url=local_url if settings.relay_on_request else settings.room_url(room),
        host_key=signer.verifier.public_b64(),
    )
    invites = InviteBook(
        clock=clock, address=address, watching=kept_watching(await store.meta(WATCHING))
    )
    link_code = await store.meta("room_link")
    if link_code is None:
        link_code = secrets.token_urlsafe(18)
        await store.set_meta("room_link", link_code)
    room_link = RoomLink(code=link_code, address=address)
    gateway = Gateway(
        room=room,
        signer=signer,
        invites=invites,
        link=room_link,
        ids=ids,
        clock=clock,
        token_ttl_s=settings.token_ttl_s,
        previous_hosts={str(key): str(value) for key, value in previous_hosts.items()},
        issued={str(key): str(value) for key, value in issued.items()},
    )
    relay = RelaySwitch(
        lambda url: RelayLink(
            url=url,
            seal=seal,
            preview=actor.preview,
            entitlement=AccountStore(state_dir).certificate,
            on_displaced=lambda: inbox.put(HostDisplaced()),
            on_status=lambda ok, why, retry: inbox.put(RelayStateChanged(ok, why, retry)),
        )
    )
    handover_desk = HandoverDesk(
        room=room,
        signer=signer,
        data_dir=settings.state_dir,
        workspace=workspace.root,
        ids=ids,
        clock=clock,
        relay=lambda: relay.link and relay.link.url,
        in_channel=lambda: shown is not None and shown.channel is not None,
    )
    host = Participant(id=HOST_PARTICIPANT_ID, name=settings.host_name, role=Role.HOST)
    shown = await open_hub_presence(
        settings,
        room,
        store,
        lambda: actor.state,
        client=hub_client,
        host_key=address.host_key,
    )
    if org_context is not None and shown is not None:
        presence = shown
        org_context.follow(lambda: presence.channel)
        team_tasks.follow(lambda: presence.channel)
        team_files.follow(lambda: presence.channel)
        team_acts.follow(lambda: presence.channel)
        if channel_chat is not None:
            channel_chat.follow(lambda: presence.channel)
        if connectors is not None:
            connectors.follow(lambda: presence.channel)
        if hub_skills is not None:
            hub_skills.follow(lambda: presence.channel)
        if org_sessions is not None:
            org_sessions.follow(lambda: presence.channel)
        if room_questions is not None:
            room_questions.follow(lambda: presence.channel)
    hub = (
        await _hub_admission(settings, store, clock, room, shown, hub_client)
        if shown is not None
        else None
    )
    agent_run = AgentRun(loop, inbox)
    namer = (
        SessionNamer(
            state_dir / "sessions" / f"{room}.db",
            store,
            agent_run.title,
            scrub=redactor.redact,
            on_named=lambda name: None if shown is None else shown.named(name),
        )
        if settings.name_sessions
        else None
    )
    ledger = ChangeLedger(workspace.root)
    briefing = BriefingService(
        agent=agent_run,
        ledger=ledger,
        workspace=workspace.root,
        owner=settings.host_name,
        scrub=redactor.redact,
    )
    chat_link, import_url = await _chat_link(inbox, registry, ids, clock, settings)
    actor = SessionActor(
        inbox=inbox,
        store=store,
        publisher=Publisher(room=room, ids=ids, clock=clock),
        gateway=gateway,
        invites=invites,
        link=room_link,
        agent_run=agent_run,
        approval_registry=registry,
        gate=gate,
        vault=AttachmentVault(state_dir / "attachments" / room),
        redactor=redactor,
        ids=ids,
        clock=clock,
        host=host,
        max_attachment_bytes=settings.max_attachment_bytes,
        max_image_bytes=settings.max_image_bytes,
        max_document_bytes=settings.max_document_bytes,
        max_inline_text_bytes=settings.max_inline_text_bytes,
        prompt_mode=settings.prompt_mode,
        chat_mode=settings.chat_mode,
        admission=settings.admission,
        skills=skills,
        mcp=mcp,
        agents=agents,
        plugins=plugins,
        data_dir=settings.state_dir,
        sandbox=box is not None,
        undo=undo,
        confirm=SystemConfirm(),
        typing_ttl_s=settings.typing_ttl_s,
        disconnect_grace_s=settings.disconnect_grace_s,
        agent_label=settings.agent_label(),
        fast_label=helper.label if helper else "",
        join_timeout_s=settings.join_timeout_s,
        max_pending_joins=settings.max_pending_joins,
        max_participants=settings.max_participants,
        hub=hub,
        idle_compact_at=settings.idle_compact_at,
        briefing=briefing,
        ledger=ledger,
        shells=shells,
        imported=imported,
        import_url=import_url,
        handover_desk=handover_desk,
        handed_over=handed_over,
        on_displaced=displaced.set,
        follower=await Follower.of(store, Path.home(), redactor),
        private=lambda: relay.link is None and (shown is None or shown.channel is None),
        namer=namer,
    )
    desk.attach(actor.board)
    people.attach(lambda: actor.state)
    actor.lend_through(people)
    if room_questions is not None:
        actor.answer_hub_through(room_questions)
    await actor.start()
    if settings.relay_url and not settings.relay_on_request:
        relay.turn_on(settings.relay_url)
    await store.set_meta(RELAY, "off" if relay.link is None else "on")
    host_token = gateway.issue(host)
    return Host(
        room=room,
        actor=actor,
        inbox=inbox,
        local=local,
        relay=relay,
        store=store,
        agent_run=agent_run,
        invites=invites,
        room_link=room_link,
        host_token=host_token,
        renew_host_token=lambda: gateway.issue(host),
        renew_every_s=gateway.ttl_s / 2,
        address=address,
        local_url=local_url,
        handover=handover_desk,
        mcp=mcp,
        code_mode=code_mode,
        shells=shells,
        diagnostics=diagnostics,
        web_search=web_search,
        import_url=import_url,
        chat_link=chat_link,
        plugins=plugins,
        shown=shown,
        org_context=org_context,
        channel_chat=channel_chat,
        connectors=connectors,
        hub_skills=hub_skills,
        room_questions=room_questions,
        displaced=displaced,
    )


async def _meta_json(store: SqliteEventStore, key: str) -> dict[str, Any]:
    """A JSON object kept in the session's meta; none, or one that is not an object, is empty."""
    try:
        found: object = json.loads(await store.meta(key) or "{}")
    except ValueError:
        return {}
    return cast("dict[str, Any]", found) if isinstance(found, dict) else {}


async def _chat_link(
    inbox: Inbox,
    registry: ApprovalRegistry,
    ids: UlidGenerator,
    clock: SystemClock,
    settings: HostSettings,
) -> tuple[McpLink | None, str | None]:
    """The link to the MCP gateway and the address a chat service is connected to. The secret
    belongs to the machine, so the address survives restarts and new sessions."""
    if not settings.mcp_url:
        return None, None
    desk = ChatDesk(
        inbox=inbox, registry=registry, ids=ids, clock=clock, timeout_s=settings.approval_timeout_s
    )
    secret = await asyncio.to_thread(load_or_create_secret, settings.state_dir)
    return McpLink(settings.mcp_url, secret, desk.offer), import_address(settings.mcp_url, secret)


async def _meta_names(store: SqliteEventStore, key: str) -> list[str]:
    """A JSON list of names kept in the session's meta."""
    try:
        stored: object = json.loads(await store.meta(key) or "[]")
    except ValueError:
        return []
    if not isinstance(stored, list):
        return []
    return [entry for entry in cast("list[object]", stored) if isinstance(entry, str)]


async def _hub_admission(
    settings: HostSettings,
    store: SqliteEventStore,
    clock: SystemClock,
    room: str,
    shown: HubPresence,
    client: HubClient,
) -> HubAdmission:
    try:
        held = await asyncio.to_thread(AccountStore(settings.state_dir).load)
    except AccountError:
        held = None
    # Passes are signed by the service this computer is signed in to.
    accounts = held.accounts if held is not None else DEFAULT_ACCOUNTS_URL
    return HubAdmission(
        room=room,
        channel=lambda: shown.channel,
        client=client,
        key=AccountsKey(accounts),
        clock=clock,
        urls=(settings.room_url(room),),
        banned=await _meta_names(store, "hub_banned"),
        # Who the host let write, by channel, for all of this computer's rooms in it.
        writers=settings.state_dir / "hub_writers.json",
        owner=held.account if held is not None else None,
    )


async def _project_notes(workspace: Workspace) -> str | None:
    """What the project tells every agent: AGENTS.md, or CLAUDE.md where there is only that."""
    root = workspace.root
    for name in ("AGENTS.md", "CLAUDE.md"):
        if (notes := await asyncio.to_thread(own_text, root / name, root)) is not None:
            return notes
    return None
