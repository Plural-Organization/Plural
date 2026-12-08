import asyncio
import json
import os
import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Protocol, cast

import structlog

from plural.agent.context.context import ContextBuilder, Environment
from plural.agent.context.telemetry import RequestDump
from plural.agent.loop.loop import AgentLoop, LoopLimits
from plural.agent.mcp import BROWSER_SERVER, McpHub, browser_spec
from plural.agent.providers.base import LLMProvider
from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.skills import SkillLibrary
from plural.agent.subagents import AgentLibrary
from plural.agent.tools.base import ToolCtx
from plural.agent.tools.core.discovery import ToolSearchTool
from plural.agent.tools.core.skill import SkillTool
from plural.agent.tools.extra.agent import AgentTool
from plural.agent.tools.extra.board import board_tools
from plural.agent.tools.extra.people import AskUserTool, TeammateTool
from plural.agent.tools.extra.preview import PreviewTool
from plural.agent.tools.extra.search import Searcher, WebSearchSlot
from plural.agent.tools.extra.sessions import AskSessionTool
from plural.agent.tools.extra.skills import skill_tools
from plural.agent.tools.extra.team_context import (
    ContextProposeTool,
    ContextReadTool,
    ContextSearchTool,
)
from plural.agent.tools.registry import Exposure, ToolRegistry, builtin_tools
from plural.core.policy.engine import Policy
from plural.host.account import AccountError, AccountStore
from plural.host.actor import SessionActor
from plural.host.agent_run import AgentRun
from plural.host.approval_registry import ApprovalRegistry
from plural.host.attachments import AttachmentVault
from plural.host.board_desk import InboxDesk, InboxPreview
from plural.host.briefing import BriefingService
from plural.host.chat_import import ChatDesk
from plural.host.config import DEFAULT_ACCOUNTS_URL, HostSettings
from plural.host.conflicts import ConflictBoard
from plural.host.connectors import RoomConnectors
from plural.host.extras import extra_for
from plural.host.gateway import Gateway
from plural.host.handover import HandedAway, HandoverDesk
from plural.host.hub import HubClient, HubPresence, open_hub_presence
from plural.host.hub_admission import HubAdmission, account_of
from plural.host.inbox import (
    HostDisplaced,
    HubQuestion,
    HubQuestionGone,
    Inbox,
    McpUpdated,
    RelayStateChanged,
    SkillsUpdated,
)
from plural.host.invites import InviteBook, RoomLink
from plural.host.ledger import ChangeLedger
from plural.host.mcp_link import McpLink, import_address, load_or_create_secret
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
from plural.host.repo import git_branch
from plural.host.room_questions import RoomQuestions
from plural.host.routing import build_helper
from plural.host.system import SystemClock, UlidGenerator
from plural.host.team import DirectoryClient, TeamProfile, TeamStore
from plural.host.team_admission import TeamAdmission
from plural.host.team_context import TeamContext
from plural.host.team_skills import TeamSkills
from plural.host.transport.base import HostTransport
from plural.host.transport.direct import DirectTransport
from plural.host.transport.relay_link import RelayLink
from plural.importers import Imported, ImportNotFound, bring_in
from plural.protocol.commands import BriefingImport
from plural.protocol.events import HostHandedOver
from plural.protocol.hub import RoomQuestion
from plural.protocol.models import HOST_PARTICIPANT_ID, Participant, Role
from plural.security.accounts_key import AccountsKey
from plural.security.keys import load_or_create_host_key
from plural.security.secrets import Redactor
from plural.security.tokens import TokenSigner
from plural.storage.session_lock import SessionBusy, SessionLock
from plural.storage.sessions import HUB_CHANNEL
from plural.storage.sqlite_store import SqliteEventStore

log = structlog.get_logger(__name__)


class Closable(Protocol):
    async def close(self) -> None: ...


@dataclass(slots=True)
class Host:
    room: str
    actor: SessionActor
    inbox: Inbox
    transport: HostTransport
    store: SqliteEventStore
    agent_run: AgentRun
    invites: InviteBook
    room_link: RoomLink
    host_token: str
    host_link: str
    mcp: McpHub | None = None
    web_search: WebSearchSlot | None = None
    conflicts: ConflictBoard | None = None
    import_url: str | None = None
    chat_link: McpLink | None = None
    plugins: PluginHost | None = None
    # How a shared room is shown on the hub; None for a private one.
    shown: HubPresence | None = None
    # The pinned pages of the room's organization and channel, kept fresh; None for a private room.
    team_context: TeamContext | None = None
    # The room's connector tools, kept fresh; None for a private room.
    connectors: RoomConnectors | None = None
    # The room's team skills, written to its skills folder; None for a private room.
    team_skills: TeamSkills | None = None
    # Plural's questions from the team's chat (ADR 0032); None for a private room.
    room_questions: RoomQuestions | None = None
    lock: SessionLock | None = None
    code_mode: Closable | None = None
    # Set when the relay gave this host's room to another host (ADR 0019).
    displaced: asyncio.Event = field(default_factory=asyncio.Event)
    # Said once the relay has taken this host in, for whoever must not look for it before.
    announce: Callable[[], None] | None = None

    async def serve(self) -> None:
        try:
            async with asyncio.TaskGroup() as group:
                group.create_task(self.actor.run(), name="actor")
                group.create_task(self.transport.serve(self.inbox), name="transport")
                group.create_task(self._leave_when_displaced(), name="displaced")
                if self.announce is not None and isinstance(self.transport, RelayLink):
                    group.create_task(self._announce_when_taken_in(self.transport), name="announce")
                if self.chat_link is not None:
                    group.create_task(self.chat_link.serve(), name="mcp_link")
                if self.team_context is not None:
                    group.create_task(self.team_context.run(), name="team_context")
                if self.connectors is not None:
                    group.create_task(self.connectors.run(), name="connectors")
                if self.team_skills is not None:
                    group.create_task(self.team_skills.run(), name="team_skills")
                if self.room_questions is not None:
                    group.create_task(self.room_questions.run(), name="room_questions")
        except* HandedAway:
            raise HandedAway(f"the room {self.room} is another host's now") from None

    async def _announce_when_taken_in(self, transport: RelayLink) -> None:
        await transport.settled()
        if self.announce is not None:
            self.announce()

    async def _leave_when_displaced(self) -> None:
        await self.displaced.wait()
        raise HandedAway

    async def close(self) -> None:
        if self.mcp is not None:
            await self.mcp.close()
        await self.agent_run.close()
        if self.code_mode is not None:
            await self.code_mode.close()
        await self.store.close()
        if self.lock is not None:
            self.lock.release()


async def _code_mode(tools: ToolRegistry) -> Closable | None:
    """Fold the file tools into `run_code`. Without the sandbox (an install that predates it),
    the agent keeps the plain file tools rather than the host failing to start."""
    # The sandbox may be missing, or half there (a bundle without its compiled parts): both
    # show as an ImportError, at import or when the toolset starts.
    try:
        from plural.agent.providers.code_mode import FOLDED, CodeMode

        code_mode = CodeMode(tools)
        await code_mode.start()
    except ImportError as error:
        log.warning(
            "code_mode.unavailable", error=str(error), hint="uv tool install --force plural-agent"
        )
        return None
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
        from plural.agent.providers.api.anthropic.oauth import AnthropicOAuthProvider
        from plural.agent.providers.web_search import (
            anthropic_oauth_search,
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
    family = "anthropic" if provider_name in {"anthropic", "anthropic_oauth"} else provider_name
    chosen, _, named = (settings.web_search_model or "").rpartition(":")
    model = named if chosen == family else settings.model
    match provider_name:
        case "anthropic" if api_key:
            return anthropic_search(model or anthropic_api.DEFAULT_MODEL, api_key, tool)
        case "anthropic_oauth" if isinstance(provider, AnthropicOAuthProvider):
            return anthropic_oauth_search(
                model or anthropic_api.DEFAULT_OAUTH_MODEL, provider.token, tool
            )
        case "openai" if api_key and model:
            return openai_search(model, api_key, tool)
        case _:
            return None


async def remember_session(
    store: SqliteEventStore,
    workspace: Path,
    settings: HostSettings,
    now: datetime,
    team: str | None = None,
) -> None:
    await store.set_meta("workspace", str(workspace))
    await store.set_meta("host_name", settings.host_name)
    await store.set_meta("team", team or "")
    if await store.meta("created_at") is None:
        await store.set_meta("created_at", now.isoformat())
    if settings.title:
        await store.set_meta("title", settings.title)


async def build_host(settings: HostSettings, *, provider: LLMProvider | None = None) -> Host:
    room = settings.room or UlidGenerator().new("r_")
    # Tasks started from here on copy this context, so every log line names the room.
    structlog.contextvars.bind_contextvars(room=room)
    try:
        workspace = await asyncio.to_thread(Workspace.at, settings.workspace)
    except FileNotFoundError as error:
        raise ConfigError(f"the workspace {settings.workspace} does not exist") from error
    imported = await _foreign(settings)
    database = settings.state_dir / "sessions" / f"{room}.db"
    try:
        lock = await asyncio.to_thread(SessionLock.take, database)
    except SessionBusy as error:
        raise ConfigError(
            f"session {room} is already running on this computer: join it, or stop that host first"
        ) from error
    store: SqliteEventStore | None = None
    try:
        store = await SqliteEventStore.open(database)
        host = await _assemble(settings, provider, room, workspace, store, imported)
    except BaseException:
        # The store's thread would keep a host that failed to start from exiting.
        if store is not None:
            await store.close()
        lock.release()
        raise
    host.lock = lock
    return host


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
    imported: BriefingImport | None = None,
) -> Host:
    api_key = resolve_api_key(settings, os.environ)
    ids, clock = UlidGenerator(), SystemClock()
    helper = build_helper(settings) if provider is None else None
    state_dir = settings.state_dir
    signer = TokenSigner(await asyncio.to_thread(load_or_create_host_key, state_dir / "host_key"))
    profile = await _team_profile(settings) if settings.team else None
    await remember_session(
        store, workspace.root, settings, clock.now(), profile.team_name if profile else None
    )
    inbox = Inbox()
    shared = bool(settings.channel or await store.meta(HUB_CHANNEL))
    # A room shown in a channel also gets its team's skills, written here (ADR 0031).
    skills = SkillLibrary(
        project=workspace.root,
        home=Path.home(),
        team=state_dir / "team-skills" / room if shared else None,
    )
    tools = builtin_tools()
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
        on_change=lambda: inbox.put(McpUpdated()),
        builtin=(
            {BROWSER_SERVER: browser_spec(settings.browser, state_dir / "browser")}
            if settings.browser not in {"", "off"}
            else None
        ),
    )
    tools.add_source(mcp, exposure=Exposure.DEFERRED)
    mcp.start()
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
    delegate = AgentTool(library=agents, tools=tools, gate=gate, environment=environment, ids=ids)
    tools.register(delegate, exposure=Exposure.DEFERRED)
    desk = InboxDesk(inbox)
    for tool in board_tools(desk):
        tools.register(tool, exposure=Exposure.DEFERRED)
    tools.register(PreviewTool(InboxPreview(inbox)))
    people = InboxPeople(inbox)
    tools.register(AskUserTool(people))
    tools.register(TeammateTool(people))
    hub_client = HubClient(AccountStore(state_dir))
    # A room shown in a channel reads what its organization and channel wrote down (ADR 0027).
    team_context = TeamContext(hub_client, room=room) if shared else None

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
    team_skills = (
        TeamSkills(hub_client, room, state_dir / "team-skills" / room, on_change=skills_changed)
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
        if team_context is not None
        else None
    )
    if connectors is not None:
        tools.add_source(connectors, exposure=Exposure.DEFERRED)
    if team_context is not None:
        tools.register(ContextSearchTool(team_context))
        tools.register(ContextReadTool(team_context))
        tools.register(ContextProposeTool(team_context))
    if settings.team:
        # A team session can ask the team's other sessions, each on its own repository.
        from plural.host.team import TeamStore
        from plural.host.team_sessions import TeamSessions

        sessions = TeamSessions(
            TeamStore(settings.state_dir, settings.team_id),
            room=room,
            repo=lambda: settings.workspace.name,
        )
        tools.register(AskSessionTool(sessions))
    tools.register(ToolSearchTool(tools))
    code_mode = await _code_mode(tools) if settings.code_mode else None
    tools.pin(name.strip() for name in settings.pinned_tools.split(",") if name.strip())
    loop = AgentLoop(
        provider=agent,
        helper=helper.provider if helper else None,
        tools=tools,
        gate=gate,
        context=ContextBuilder(
            environment=environment,
            project_notes=await _project_notes(workspace),
            skills=skills,
            agents=agents,
            plugins=plugins,
            team=team_context,
            tool_rules=tools.guidelines(),
        ),
        tool_ctx=ToolCtx(workspace=workspace, backend=LocalBackend()),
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
        ),
    )
    delegate.attach(lambda: loop)
    log.info("agent.models", main=settings.agent_label(), fast=helper.label if helper else "")
    previous_hosts = await _meta_json(store, "previous_hosts")
    issued = await _meta_json(store, "issued_tokens")
    pending = await _meta_json(store, "handover_pending")
    handed_over = HostHandedOver.model_validate(pending) if pending else None
    displaced = asyncio.Event()
    room_url = settings.room_url(room)
    invites = InviteBook(clock=clock, link_base=room_url)
    link_code = await store.meta("room_link")
    if link_code is None:
        link_code = secrets.token_urlsafe(18)
        await store.set_meta("room_link", link_code)
    room_link = RoomLink(code=link_code, link_base=room_url)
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
    handover_desk = HandoverDesk(
        room=room,
        signer=signer,
        data_dir=settings.state_dir,
        workspace=workspace.root,
        ids=ids,
        clock=clock,
        # The relay is what hands the room to another host; a direct address cannot move.
        allowed=bool(settings.relay_url) and not settings.team,
    )
    host = Participant(id=HOST_PARTICIPANT_ID, name=settings.host_name, role=Role.HOST)
    team = await _team_admission(settings, store, clock, room, profile) if profile else None
    board = ConflictBoard(workspace.root) if settings.team else None
    shown = await open_hub_presence(settings, room, store, lambda: actor.state, client=hub_client)
    if team_context is not None and shown is not None:
        presence = shown
        team_context.follow(lambda: presence.channel)
        if connectors is not None:
            connectors.follow(lambda: presence.channel)
        if team_skills is not None:
            team_skills.follow(lambda: presence.channel)
        if room_questions is not None:
            room_questions.follow(lambda: presence.channel)
    hub = (
        await _hub_admission(settings, store, clock, room, shown, hub_client)
        if shown is not None
        else None
    )
    agent_run = AgentRun(loop, inbox)
    redactor = Redactor.from_environment(
        os.environ,
        extra=(
            *provider_secrets(settings, api_key),
            *(helper.secrets if helper else ()),
            *mcp.secrets(),
        ),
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
        typing_ttl_s=settings.typing_ttl_s,
        agent_label=settings.agent_label(),
        fast_label=helper.label if helper else "",
        join_timeout_s=settings.join_timeout_s,
        max_pending_joins=settings.max_pending_joins,
        max_participants=settings.max_participants,
        team=team,
        hub=hub,
        conflicts=board,
        briefing=briefing,
        ledger=ledger,
        team_sweep_s=settings.team_roster_ttl_s,
        imported=imported,
        import_url=import_url,
        handover_desk=handover_desk,
        handed_over=handed_over,
        on_displaced=displaced.set,
    )
    desk.attach(actor.board)
    people.attach(lambda: actor.state)
    actor.lend_through(people)
    if room_questions is not None:
        actor.answer_hub_through(room_questions)
    await actor.start()
    transport: HostTransport = (
        RelayLink(
            url=settings.relay_url,
            room=room,
            signer=signer,
            preview=actor.preview,
            entitlement=AccountStore(state_dir).certificate,
            on_displaced=lambda: inbox.put(HostDisplaced()),
            on_status=lambda ok, why, retry: inbox.put(RelayStateChanged(ok, why, retry)),
        )
        if settings.relay_url
        else DirectTransport(host=settings.bind_host, port=settings.port)
    )
    host_token = gateway.issue(host)
    return Host(
        room=room,
        actor=actor,
        inbox=inbox,
        transport=transport,
        store=store,
        agent_run=agent_run,
        invites=invites,
        room_link=room_link,
        host_token=host_token,
        host_link=f"{room_url}?token={host_token}",
        mcp=mcp,
        code_mode=code_mode,
        web_search=web_search,
        conflicts=board,
        import_url=import_url,
        chat_link=chat_link,
        plugins=plugins,
        shown=shown,
        team_context=team_context,
        connectors=connectors,
        team_skills=team_skills,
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


async def _team_profile(settings: HostSettings) -> TeamProfile:
    profile = await asyncio.to_thread(TeamStore(settings.state_dir, settings.team_id).load)
    if profile is None:
        raise ConfigError("this session is for a team, but you are not in one")
    return profile


async def _team_admission(
    settings: HostSettings,
    store: SqliteEventStore,
    clock: SystemClock,
    room: str,
    profile: TeamProfile,
) -> TeamAdmission:
    directory = DirectoryClient(TeamStore(settings.state_dir, settings.team_id), profile)
    return TeamAdmission(
        team_id=profile.team_id,
        team_key=profile.team_key,
        members=directory.members,
        urls=(settings.room_url(room),),
        clock=clock,
        banned=await _meta_names(store, "team_banned"),
        roster_ttl_s=settings.team_roster_ttl_s,
    )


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
    )


async def _project_notes(workspace: Workspace) -> str | None:
    path = workspace.root / "AGENTS.md"
    try:
        return await asyncio.to_thread(path.read_text, encoding="utf-8")
    except FileNotFoundError:
        return None
