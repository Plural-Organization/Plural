import asyncio
import base64
import binascii
import hashlib
import json
import sqlite3
from collections.abc import Callable, Coroutine, Sequence
from contextlib import suppress
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from functools import partial
from pathlib import Path, PurePath

import structlog
from pydantic import ValidationError

from plural import __version__
from plural.agent.loop import events as agent
from plural.agent.loop.loop import BriefingFailed
from plural.agent.loop.messages import Message, NotesTurn, UserTurn, chat_lines
from plural.agent.loop.models import AskFailed
from plural.agent.mcp import McpError, McpHub, ServerSpec
from plural.agent.prompts import prompt
from plural.agent.providers.base import LlmImage
from plural.agent.skills import SKILL_COMMAND, Package, SkillError, SkillLibrary, parse_package
from plural.agent.subagents import AgentError, AgentLibrary, AgentSpec, agent_tools
from plural.agent.tools.base import ToolError
from plural.agent.tools.core.bash import Shells
from plural.agent.tools.extra.board import AGENT_AUTHOR, BoardRefused
from plural.agent.tools.extra.people import Helper
from plural.core import (
    access,
    approvals,
    briefings,
    chat,
    joins,
    people,
    policies,
    proposals,
    visibility,
)
from plural.core import handover as handovers
from plural.core.errors import (
    Conflict,
    DomainError,
    Forbidden,
    Invalid,
    NotFound,
    TryLater,
    Unauthorized,
)
from plural.core.ports import Clock, EventStore, IdGenerator
from plural.core.provenance import direct, from_inbox, from_proposal, merge
from plural.core.roles import authorize
from plural.core.state import reduce
from plural.daemon.confirm import Confirm, ConfirmUnavailable
from plural.daemon.remote.store import RemoteState, RemoteStore, RemoteStoreError
from plural.host import history
from plural.host.agent_run import AgentRun
from plural.host.approval_registry import ApprovalRegistry
from plural.host.attachments import (
    SUPPORTED,
    AttachmentVault,
    UploadError,
    Uploads,
    as_text,
    document_type,
    image_type,
    kind_of,
    size_text,
)
from plural.host.briefing import BriefingService
from plural.host.config import DEMO_AGENT
from plural.host.follow import Follower
from plural.host.gateway import Admission, Gateway, NeedsApproval
from plural.host.handover import GRANT_PATIENCE, OFFER_TTL, HandoverDesk
from plural.host.history import restored_note
from plural.host.hub_admission import HubAdmission, HubAnswer, HubMember, account_of
from plural.host.hub_admission import participant_id_of as hub_participant_id
from plural.host.inbox import (
    AgentOutput,
    Answers,
    AppRequest,
    ApprovalExpired,
    ApprovalNeeded,
    ApprovalPutOff,
    AsideReply,
    BoardRequest,
    BriefingReady,
    BrowserRequest,
    ChatAccepted,
    DelegationNeeded,
    DelegationResult,
    DevicePairAnswered,
    Disconnected,
    DisconnectExpired,
    ForeignNews,
    HandoverLapsed,
    HostDisplaced,
    HubAnswered,
    HubQuestion,
    HubQuestionGone,
    HubSweep,
    IdleCompactionDue,
    Inbox,
    InboxMessage,
    Incoming,
    JoinExpired,
    McpUpdated,
    PeopleDropped,
    PluginLineFlush,
    PluginLineUpdate,
    PluginNotify,
    PluginPrompt,
    PluginQuestion,
    PluginReply,
    PluginShow,
    PreviewRequest,
    QuestionNeeded,
    Reconfigure,
    RelayStateChanged,
    RenewTokens,
    ShellsChanged,
    SkillsReply,
    SkillsUpdated,
    StepsShown,
    TypingExpired,
    WindowLearned,
)
from plural.host.inbox_text import item_text
from plural.host.invites import InviteBook, RoomLink
from plural.host.jobs import JOB, JOBS_IN_A_ROW, job_text, job_title
from plural.host.ledger import ChangeLedger
from plural.host.naming import SessionNamer
from plural.host.people_desk import InboxPeople, lent_run
from plural.host.plugins import (
    CommandContext,
    PluginCommand,
    PluginError,
    PluginHost,
    PromptInfo,
    RunInfo,
)
from plural.host.policy_gate import HostPolicyGate
from plural.host.preview import PreviewProxy
from plural.host.publisher import Publisher
from plural.host.room_questions import PLURAL_PEER, RoomQuestions
from plural.host.system import wait_until
from plural.host.transport.base import Connection
from plural.host.undo import FileUndo, given
from plural.protocol.codec import ProtocolError, decode_command
from plural.protocol.commands import (
    MAX_PROMPT_CHARS,
    AccessDecide,
    AccessRequest,
    AdmissionSet,
    AgentAsk,
    AgentsCreate,
    AgentsRemove,
    AgentsToggle,
    ApprovalRespond,
    ApproverSet,
    AttachmentFetch,
    BackgroundStop,
    BoardClear,
    BoardDraw,
    BoardErase,
    BoardMove,
    BoardOpen,
    BriefingDecide,
    BriefingImport,
    BriefingRequest,
    BriefingSharingSet,
    BrowserAnswer,
    BrowserOffer,
    ChatModeSet,
    ChatSend,
    Command,
    CommandRun,
    ContextCompact,
    CursorSet,
    DelegationAccept,
    DelegationFinish,
    DelegationProgress,
    FileAttach,
    FilesRestore,
    GuestAgentSet,
    HelperSet,
    HistoryGet,
    HostHandoverAnswer,
    HostHandoverCancel,
    HostHandoverFetch,
    HostHandoverOffer,
    HostHandoverReady,
    ImportLink,
    InboxStart,
    InboxStartMode,
    InviteCreate,
    JoinDecide,
    LinkRevoke,
    McpAdd,
    McpImport,
    McpRemove,
    McpRestart,
    McpToggle,
    ParticipantRevoke,
    ParticipantSetRole,
    PeerAsk,
    PeerDecide,
    PermissionModeSet,
    PluginAnswer,
    PluginsCreate,
    PluginsReload,
    PluginsRemove,
    PolicyAdd,
    PolicyRemove,
    PreviewOpen,
    PreviewSet,
    PromptModeSet,
    PromptSubmit,
    ProposalDecide,
    QuestionAnswer,
    QueueCancel,
    RunAbort,
    SelectionSet,
    SessionFork,
    SessionHello,
    SkillsInstall,
    SkillsRemove,
    SkillsSearch,
    SkillsSwitch,
    TaskStart,
    TraceGet,
    TrustedSet,
    TypingSet,
)
from plural.protocol.envelope import Envelope, ErrorCode, ErrorInfo
from plural.protocol.events import (
    AgentAnswered,
    AgentChanged,
    AgentsChanged,
    ApprovalRequested,
    ApproverChanged,
    AttachmentAdded,
    AttachmentData,
    BackgroundChanged,
    BoardCleared,
    BoardErased,
    BoardMoved,
    BoardOpened,
    BoardStroked,
    BriefingDelivered,
    BriefingImported,
    BriefingResolved,
    BriefingSharingChanged,
    BrowserAsked,
    ChatModeChanged,
    CommandInvoked,
    CommandReplied,
    ContextCompacted,
    ContextCompacting,
    ContextUsage,
    DelegationFinished,
    DelegationRequested,
    ErrorRaised,
    Event,
    EventRecord,
    FilesRestored,
    GuestAgentChanged,
    HelperChanged,
    HostHandedOver,
    ImportLinkShown,
    InviteCreated,
    JoinPending,
    JoinRefused,
    McpChanged,
    MessageDelta,
    MessageEnded,
    MessageStarted,
    ParticipantCursor,
    ParticipantJoined,
    ParticipantLeft,
    ParticipantRevoked,
    ParticipantRoleChanged,
    ParticipantSealed,
    ParticipantSelected,
    ParticipantTyping,
    PeerAnswered,
    PeerAsked,
    PeerResolved,
    PermissionModeChanged,
    PluginAsked,
    PluginContextAdded,
    PluginLineSet,
    PluginNotified,
    PluginsChanged,
    PluginShown,
    PolicyRuleAdded,
    PolicyRuleRemoved,
    PreviewChanged,
    PreviewOpened,
    PromptAccepted,
    PromptDequeued,
    PromptModeChanged,
    ProposalApproved,
    QuestionAnswered,
    QuestionAsked,
    RelayStatus,
    RunEnded,
    RunStarted,
    SessionForked,
    SessionLive,
    SessionSnapshot,
    SessionSwitch,
    SessionWelcome,
    SkillsChanged,
    SkillsFound,
    StepsChanged,
    ToolEnded,
    ToolOutput,
    ToolsLoaded,
    ToolStarted,
    TraceFound,
    TrustedChanged,
    UsageRecorded,
)
from plural.protocol.hub import InboxKind, RoomQuestion
from plural.protocol.models import (
    BOARD_DECIMALS,
    Actor,
    ActorKind,
    AdmissionMode,
    ApprovalDecision,
    AskKind,
    AttachmentMeta,
    BoardShape,
    BoardStroke,
    BoardView,
    BriefingDecision,
    BriefingImportView,
    BriefingRequestView,
    BriefingSharing,
    ChatMode,
    ContextView,
    DelegationOutcome,
    DelegationView,
    Delivery,
    DequeueReason,
    GuestAgent,
    HandoverEnd,
    JoinDecision,
    Participant,
    PeerRequestView,
    PermissionMode,
    PluginStatus,
    PreviewView,
    PromptMode,
    Provenance,
    QuestionView,
    Role,
    RunEndReason,
    SessionState,
    SkillScope,
    Span,
    SpanKind,
    StepState,
    StepView,
    TaskOrigin,
    Usage,
    UsageLine,
)
from plural.protocol.preview import (
    PREVIEW_TITLE_CHARS,
    LocalTarget,
    PreviewTarget,
    SiteTarget,
)
from plural.protocol.relay import NO_ROOM
from plural.security import device_proof
from plural.security.secrets import RedactedStreams, Redactor, is_denied_path
from plural.storage.imports import IMPORTED_AS_OF, exchange_events, newest
from plural.storage.sessions import WATCHING, fork_session, read_session, session_path

log = structlog.get_logger(__name__)


def _turns_danger_on(command: Command, mode: PermissionMode) -> bool:
    """What a device may not do: run commands unasked (ADR 0039), nor, while the computer has
    danger on, let someone write, whose commands would then run unasked too."""
    match command:
        case PermissionModeSet(mode=PermissionMode.DANGER) | TrustedSet(enabled=True):
            return True
        case (
            ParticipantSetRole(role=Role.PARTICIPANT)
            | AccessDecide(decision="allow")
            | JoinDecide(decision="allow")
            | AdmissionSet(mode=AdmissionMode.OPEN)
            | InviteCreate(role=Role.PARTICIPANT)
        ):
            return mode is PermissionMode.DANGER
        case _:
            return False


# What a host refuses once its successor has accepted: nothing new for the agent starts.
NEW_WORK = (PromptSubmit, TaskStart, ProposalDecide, ContextCompact, CommandRun, SessionFork)

# All a host still answers once the session is packed: reading, presence, the run's own answers and
# the handover itself. Anything else would be written to a log the successor does not get.
AFTER_PACK = (
    HistoryGet,
    AttachmentFetch,
    TraceGet,
    TypingSet,
    CursorSet,
    SelectionSet,
    ApprovalRespond,
    RunAbort,
    HostHandoverOffer,
    HostHandoverAnswer,
    HostHandoverFetch,
    HostHandoverReady,
    HostHandoverCancel,
)
HANDING_OVER = "the host is being handed over; this waits for the new host"
NOT_SHARED = "this session is no longer shared on the hub"
CANNOT_ASK = "cannot check with the hub right now, try again"
NOT_PAIRED = "this device has no host rights on this computer: pair it again"
# How often a device's connection looks for a change in the computer's list, and reads it anyway.
DEVICE_POLL_S = 1.0
DEVICE_RECHECK_S = 30.0

PLAN_NOTE = prompt("plan")
# Someone who missed more events than this gets the session as it is now, in one message: each event
# is a message of its own, and that many at once are more than their line's queue holds.
MAX_CATCH_UP = 500
MAX_REPLY_CHARS = 8000
MAX_DISPLAY_CHARS = 500
MAX_SHOWN_CHARS = 20_000
MAX_LINE_CHARS = 80
LINE_INTERVAL_S = 1.0
QUESTION_TIMEOUT_S = 300.0
# A quiet room is summarized at this share of its prompt cache's life, before the cache lapses,
# and only on a cache of at least half an hour: a five-minute cache lapses in a coffee break.
IDLE_SHARE_OF_TTL = 0.9
IDLE_MIN_TTL_S = 1800.0


def _check_points(kind: BoardShape, points: tuple[float, ...]) -> None:
    """A pen or an eraser needs whole points, a text one point, a shape or an image two corners."""
    if len(points) % 2 != 0:
        raise Invalid("a stroke needs x and y for every point")
    if kind is BoardShape.TEXT and len(points) != 2:
        raise Invalid("a text needs one point")
    if kind not in (BoardShape.PEN, BoardShape.ERASE, BoardShape.TEXT) and len(points) != 4:
        raise Invalid("a shape needs its two corners")


@dataclass(slots=True)
class Knock:
    request_id: str
    connection: Connection
    need: NeedsApproval
    timer: asyncio.TimerHandle


@dataclass(frozen=True, slots=True)
class HubArrival:
    """Someone from the hub whose hello is answered once the hub has been asked about them."""

    connection: Connection
    envelope_id: str
    hello: SessionHello
    account: str
    # Who the pass names; None for someone back with their token.
    member: HubMember | None


class SessionActor:
    def __init__(
        self,
        *,
        inbox: Inbox,
        store: EventStore,
        publisher: Publisher,
        gateway: Gateway,
        invites: InviteBook,
        link: RoomLink,
        agent_run: AgentRun,
        approval_registry: ApprovalRegistry,
        gate: HostPolicyGate,
        vault: AttachmentVault,
        redactor: Redactor,
        ids: IdGenerator,
        clock: Clock,
        host: Participant,
        max_attachment_bytes: int,
        max_image_bytes: int,
        max_document_bytes: int = 20_000_000,
        max_inline_text_bytes: int = 256_000,
        prompt_mode: PromptMode | None = None,
        chat_mode: ChatMode | None = None,
        admission: AdmissionMode | None = None,
        skills: SkillLibrary | None = None,
        mcp: McpHub | None = None,
        agents: AgentLibrary | None = None,
        plugins: PluginHost | None = None,
        # Where sessions are kept, for forking this one; None on a host that cannot fork.
        data_dir: Path | None = None,
        sandbox: bool = False,
        undo: FileUndo | None = None,
        confirm: Confirm | None = None,
        typing_ttl_s: float = 6.0,
        disconnect_grace_s: float = 5.0,
        agent_label: str = "",
        fast_label: str = "",
        join_timeout_s: float = 120.0,
        max_pending_joins: int = 5,
        max_participants: int = 20,
        hub: HubAdmission | None = None,
        # A quiet room whose conversation is at least this big is summarized before its cache
        # lapses; 0 never does.
        idle_compact_at: int = 0,
        briefing: BriefingService | None = None,
        ledger: ChangeLedger | None = None,
        shells: Shells | None = None,
        imported: BriefingImport | None = None,
        import_url: str | None = None,
        handover_desk: HandoverDesk | None = None,
        handed_over: HostHandedOver | None = None,
        on_displaced: Callable[[], None] | None = None,
        # The other agent's session this one was continued from, and whether the room is seen by
        # nobody but the host: what the person does there is theirs until they share it.
        follower: Follower | None = None,
        private: Callable[[], bool] = lambda: False,
        namer: SessionNamer | None = None,
    ) -> None:
        self._namer = namer
        self._follower = follower
        self._private = private
        self._desk = handover_desk
        self._handed_over = handed_over
        self._on_displaced = on_displaced
        self._handover_timer: asyncio.TimerHandle | None = None
        self._imported = imported
        self._import_url = import_url
        self._briefing = briefing
        self._ledger = ledger
        self._shells = shells
        # What the agent changed in the current run, for run_end hooks.
        self._run_changes: ChangeLedger | None = None
        self._hook_prompts: set[str] = set()
        # How often its own commands may still wake the agent; none once a person stopped it.
        self._job_wakes = JOBS_IN_A_ROW
        # Plugin status lines waiting for their one-a-second slot, and when each last changed.
        self._lines_waiting: dict[str, str] = {}
        self._lines_at: dict[str, float] = {}
        # Plugin questions waiting for an answer, by id, and the one each person has open.
        self._questions: dict[str, PluginQuestion] = {}
        self._question_of: dict[str, str] = {}
        # The agent's own questions to people, and tasks it handed to lent agents, by id.
        self._asking: dict[str, asyncio.Future[Answers | None]] = {}
        self._tasks: dict[str, DelegationNeeded] = {}
        # Asks from the organization's other rooms: the run answering each, and its last words.
        self._peer_runs: dict[str, PeerRequestView] = {}
        # Where Plural's questions from the team's chat are answered (ADR 0033).
        self._hub_answers: RoomQuestions | None = None
        self._hub_asked: dict[str, RoomQuestion] = {}
        self._peer_text: dict[str, str] = {}
        self._people: InboxPeople | None = None
        self._briefing_at: dict[str, datetime] = {}
        # None while the room is private.
        self._hub = hub
        # By connection id, and whether a question to the hub is on its way.
        self._arrivals: dict[str, HubArrival] = {}
        self._asking_hub = False
        self._access_denied: dict[str, datetime] = {}
        self._inbox = inbox
        self._store = store
        self._publisher = publisher
        self._gateway = gateway
        self._invites = invites
        self._link = link
        self._join_timeout_s = join_timeout_s
        self._max_pending_joins = max_pending_joins
        self._max_participants = max_participants
        self._knocking: dict[str, Knock] = {}
        self._agent = agent_run
        # The run the spans being stored belong to, kept for those that close after it ends.
        self._span_run = ""
        self._registry = approval_registry
        self._gate = gate
        self._vault = vault
        self._redactor = redactor
        self._streams = RedactedStreams(redactor)
        self._ids = ids
        self._clock = clock
        self._host = host
        self._max_attachment_bytes = max_attachment_bytes
        self._max_image_bytes = max_image_bytes
        self._max_document_bytes = max_document_bytes
        self._max_inline_text_bytes = max_inline_text_bytes
        self._uploads = Uploads(max(max_attachment_bytes, max_image_bytes, max_document_bytes))
        self._initial_mode = prompt_mode
        self._initial_chat = chat_mode
        # Room chat posted for the agent since its last run: who wrote it, and what.
        self._unheard: list[tuple[Participant, str]] = []
        # Inbox items already put to work here; the hub's `accepted` is what lasts.
        self._inbox_started: set[str] = set()
        self._initial_admission = admission
        self._skills = skills
        self._mcp = mcp
        self._agents = agents
        self._plugins = plugins
        self._data_dir = data_dir
        # The connections of devices with host rights (ADR 0039), each with its key.
        self._devices: dict[str, tuple[Connection, str]] = {}
        self._watching_devices = False
        # The host's new devices waiting for a yes at the computer, by key: every connection of
        # one device waits for the one question (a reload or a second view opens another).
        self._pairing: dict[str, dict[str, tuple[Connection, str, int | None]]] = {}
        self._confirm = confirm
        self._jobs: set[asyncio.Task[None]] = set()
        # A question of `agent.ask` is being answered: one at a time.
        self._aside = False
        self._typing_ttl_s = typing_ttl_s
        self._disconnect_grace_s = disconnect_grace_s
        self._disconnecting: dict[str, asyncio.TimerHandle] = {}
        self._agent_label = agent_label
        self._fast_label = fast_label
        self._typing: dict[str, asyncio.TimerHandle] = {}
        self._selecting: set[str] = set()
        self._pointing: set[str] = set()
        # The host's app whose pages the agent works in, and what it was asked there (ADR 0065).
        self._browser: Connection | None = None
        self._browsing: dict[str, asyncio.Future[BrowserAnswer | None]] = {}
        self._preview = PreviewProxy(
            publisher.room, online=publisher.is_online, only_watches=self._only_watches
        )
        self._state = SessionState()
        self._streaming: dict[str, str] = {}
        self._idle_compact_at = idle_compact_at
        self._idle_timer: asyncio.TimerHandle | None = None
        self._idle_run: str | None = None
        self._timers: dict[str, asyncio.TimerHandle] = {}
        # Whether this computer can keep commands in a box.
        self._sandbox = sandbox
        self._undo = undo

    @property
    def state(self) -> SessionState:
        return self._state

    @property
    def preview(self) -> PreviewProxy:
        return self._preview

    async def start(self) -> None:
        records = await self._store.read()
        for record in records:
            self._state = reduce(self._state, record)
        if self._agents is not None:
            # Sub-agents the host turned off stay off after a restart.
            with suppress(ValueError, TypeError):
                off = json.loads(await self._store.meta("agents_off") or "[]")
                self._agents.set_off({str(name) for name in off})
        if self._undo is not None:
            await self._undo.open(records)
        await self._take_the_seat()
        if self._state.preview is not None:
            await self._emit(PreviewChanged(preview=None))
        self._sync_policy()
        await self._recall(records)
        self._agent.load_tools(self._state.loaded_tools)
        if self._ledger is not None:
            for record in records:
                self._ledger.observe(record.event)
        if (offer := handovers.end(self._state, HandoverEnd.CANCELLED)) is not None:
            await self._emit(offer)
        for stale in list(self._state.briefing_requests.values()):
            await self._emit(
                BriefingResolved(
                    request_id=stale.id,
                    participant_id=stale.participant_id,
                    decision=BriefingDecision.DENIED,
                )
            )
        for resolved in approvals.abandon_all(self._state):
            await self._emit(resolved)
        # Nothing waits on questions or tasks from before a restart, and nobody is connected yet.
        await self._close_people("the host restarted", DelegationOutcome.EXPIRED)
        for stale_ask in list(self._state.peer_requests.values()):
            await self._emit(
                PeerResolved(
                    request_id=stale_ask.id,
                    participant_id=stale_ask.participant_id,
                    granted=False,
                )
            )
        for lender in list(self._state.helpers):
            await self._emit(HelperChanged(participant_id=lender, helper=None))
        for left_waiting in joins.abandon_all(self._state, JoinDecision.EXPIRED):
            await self._emit(left_waiting)
        if self._state.run is not None:
            await self._emit(
                RunEnded(
                    run_id=self._state.run.id, reason=RunEndReason.ERROR, error="host restarted"
                )
            )
        for entry in self._state.queue:
            await self._emit(
                PromptDequeued(prompt_id=entry.prompt_id, reason=DequeueReason.DROPPED)
            )
        for participant in self._state.participants.values():
            if participant.connected:
                await self._emit(ParticipantLeft(participant_id=participant.id))
        if self._hub is None:
            await self._remove_hub_people()
        if self._host.id not in self._state.participants:
            await self._emit(ParticipantJoined(participant=self._host), actor_id=self._host.id)
        if self._agent_label and (
            self._state.agent != self._agent_label or self._state.fast_agent != self._fast_label
        ):
            await self._emit(
                AgentChanged(agent=self._agent_label, fast=self._fast_label), actor_id=self._host.id
            )
        if self._initial_mode is not None:
            await self._set_prompt_mode(self._initial_mode, actor_id=self._host.id)
        if self._initial_chat is not None or not records:
            # A new session answers every message; the host turns on mention mode when the room
            # wants to chat among itself. One resumed keeps the mode it had.
            await self._set_chat_mode(self._initial_chat or ChatMode.ALL, actor_id=self._host.id)
        if self._initial_admission is not None:
            changed = joins.set_admission(self._state, self._initial_admission)
            if changed is not None:
                await self._emit(changed, actor_id=self._host.id)
        if self._handed_over is not None or self._state.permission_mode is PermissionMode.DANGER:
            # A host continuing its own session keeps the mode it left, except danger: that one is
            # turned on by name for the time the host watches, never left on across a restart. One
            # handed the room by another host starts in default, as the mode was that host's choice.
            await self._set_permission_mode(PermissionMode.DEFAULT, actor_id=self._host.id)
        elif self._state.permission_mode is PermissionMode.SANDBOX and not self._sandbox:
            # The session came from a computer that had one.
            await self._set_permission_mode(PermissionMode.DEFAULT, actor_id=self._host.id)
        # Like danger mode, trust never survives a restart.
        for person in self._state.trusted:
            await self._emit(
                TrustedChanged(participant_id=person, enabled=False), actor_id=self._host.id
            )
        if self._imported is not None:
            with suppress(Conflict):
                await self._import_briefing(self._host, self._imported)
        if self._skills is not None:
            await self._skills.refresh()
            await self._sync_skills()
        await self._sync_context(self._agent.fill())
        self._background(self._learn_window())
        await self._sync_mcp()
        await self._sync_agents()
        # Commands of the host that wrote this log ended with it, or run in the session this one
        # was forked from.
        await self._sync_background()
        if self._plugins is not None:
            await self._load_plugins(self._plugins)

    async def _recall(self, records: Sequence[EventRecord]) -> None:
        """Gives the agent the conversation the records hold."""
        # Chat the agent had not read yet still goes with the next prompt, as its author's words.
        self._unheard = [
            (author, posted.text)
            for posted in history.unheard(records)
            if (author := self._state.participants.get(posted.author_id)) is not None
        ]
        if conversation := await self._history(records):
            self._agent.restore(conversation)
        if self._state.briefings_imported or self._state.handovers:
            # What an earlier host wrote is, to this one, what a guest wrote (ADR 0019).
            self._agent.mark_shared()

    def _may_follow(self) -> bool:
        return self._state.run is None and not self._agent.active and self._private()

    async def _follow(self, follower: Follower, message: ForeignNews) -> None:
        """Records what was said in the other agent's session as this session's own turns."""
        if message.since != follower.since or not self._may_follow():
            return
        events: list[Event] = []
        try:
            for exchange in newest(message.news.exchanges):
                prompt_id, run_id = self._ids.new("pm_"), self._ids.new("run_")
                events += exchange_events(exchange, prompt_id, run_id, f"{run_id}_msg")
            for event in events:
                event.model_dump_json()
        except ValueError:
            # All of it or nothing: half a turn would leave a run that never ends. It is not tried
            # again, as it would fail the same way.
            log.exception("follow.unusable")
            events = []
        for event in events:
            await self._emit(event, actor_id=self._host.id)
        follower.took(message)
        await self._store.set_meta(IMPORTED_AS_OF, follower.since.isoformat())
        await self._recall(await self._store.read())
        await self._sync_context(self._agent.fill())

    async def run(self) -> None:
        sweepers: list[asyncio.Task[None]] = []
        if self._hub is not None:
            self._hub.start()
            sweepers.append(asyncio.create_task(self._sweep_hub_loop(self._hub.sweep_s)))
        sweepers.append(asyncio.create_task(self._renew_tokens_loop(self._gateway.ttl_s / 2)))
        if self._follower is not None:
            following = self._follower.run(self._inbox.put, self._may_follow)
            sweepers.append(asyncio.create_task(following, name="follow"))
        try:
            while True:
                message = await self._inbox.get()
                try:
                    await self._handle(message)
                except Exception:
                    log.exception("actor.message_failed", message=type(message).__name__)
        finally:
            for sweeper in sweepers:
                sweeper.cancel()
            for timer in self._disconnecting.values():
                timer.cancel()
            if self._idle_timer is not None:
                self._idle_timer.cancel()
            if self._hub is not None:
                await self._hub.stop()

    async def _renew_tokens_loop(self, every_s: float) -> None:
        while True:
            await wait_until(self._clock, self._clock.now() + timedelta(seconds=every_s))
            self._inbox.put(RenewTokens())

    async def _sync_background(self) -> None:
        commands = () if self._shells is None else self._shells.views()
        if commands != self._state.background:
            await self._emit(BackgroundChanged(commands=commands), actor_id=self._host.id)

    async def _shells_ended(self) -> None:
        """Wake the agent with what it left in the background, once it is free: a run that goes on
        may read it by itself."""
        if self._shells is None or self._state.run is not None or self._job_wakes == 0:
            return
        if self._desk is not None and self._desk.frozen:
            return
        if not self._shells.any_ended():
            return
        self._job_wakes -= 1
        ended = self._shells.take_ended()
        provenance = direct(self._host.id, self._host.role)
        for item in ended:
            if item.provenance is not None:
                provenance = merge(provenance, item.provenance)
        await self._accept(
            self._host,
            text=self._redactor.redact(job_text(ended, last=self._job_wakes == 0)),
            delivery=Delivery.FOLLOW_UP,
            attachments=(),
            provenance=provenance,
            via=JOB,
            display=job_title(ended),
        )

    async def _show_steps(self, steps: tuple[StepView, ...]) -> None:
        if steps != self._state.steps and not (self._desk is not None and self._desk.frozen):
            await self._emit(StepsChanged(steps=steps), actor_id=self._host.id)

    async def _renew_tokens(self) -> None:
        """A token lives `token_ttl_s`; a connection outlives it, so each one here gets a fresh
        token in a second welcome, which every client takes as its token from then on."""
        for connection, participant_id in self._publisher.bound():
            participant = self._state.participants.get(participant_id)
            if participant is None:
                continue
            device = self._devices.get(connection.id)
            token = self._gateway.issue(participant, device=device[1] if device else None)
            if self._gateway.remember(token):
                await self._store.set_meta("issued_tokens", json.dumps(self._gateway.issued))
            self._publisher.deliver(
                connection,
                SessionWelcome(
                    room=self._publisher.room,
                    token=token,
                    participant=participant,
                    base_policy=policies.to_views(self._gate.policy.rules, prefix="base"),
                    agent=self._agent_label,
                    sandbox=self._sandbox,
                ),
            )

    async def _sweep_hub_loop(self, every_s: float) -> None:
        while True:
            await asyncio.sleep(every_s)
            self._inbox.put(HubSweep())

    def _ask_hub(self) -> None:
        """Asks about everyone from the hub who is here or waiting, one question at a time and
        off this loop, so a slow hub does not stall the room."""
        if self._hub is None or self._asking_hub:
            return
        asked = {arrival.account for arrival in self._arrivals.values()}
        for person in self._state.participants.values():
            account = account_of(person.id)
            if account is not None and person.connected:
                asked.add(account)
        if not asked:
            return
        self._asking_hub = True
        self._background(self._question_hub(self._hub, frozenset(asked)))

    async def _question_hub(self, hub: HubAdmission, asked: frozenset[str]) -> None:
        self._inbox.put(HubAnswered(asked, await hub.ask(asked)))

    async def _hub_answered(self, asked: frozenset[str], answer: HubAnswer) -> None:
        self._asking_hub = False
        waiting = [arrival for arrival in self._arrivals.values() if arrival.account in asked]
        for arrival in waiting:
            del self._arrivals[arrival.connection.id]
        refusal: DomainError | None = None
        if answer.gone:
            await self._remove_hub_people()
            refusal = Unauthorized(NOT_SHARED)
        elif answer.allowed is None and not answer.patient:
            # Not a removal: their tokens stay for when the hub answers again.
            await self._part_hub_people()
            refusal = Conflict(CANNOT_ASK)
        elif answer.allowed is not None:
            for person in list(self._state.participants.values()):
                account = account_of(person.id)
                if account in asked and account not in answer.allowed:
                    await self._remove(person.id, "you are no longer in this organization")
        for arrival in waiting:
            left_out = answer.allowed is not None and arrival.account not in answer.allowed
            await self._answer_arrival(
                arrival, Unauthorized("access revoked") if left_out else refusal
            )
        if self._arrivals:
            self._ask_hub()

    async def _answer_arrival(self, arrival: HubArrival, refusal: DomainError | None) -> None:
        try:
            if refusal is not None:
                raise refusal
            since = arrival.hello.since
            if arrival.hello.handovers != self._state.handovers:
                since = None
            await self._welcome(arrival.connection, self._arrival_admission(arrival), since=since)
        except DomainError as error:
            self._reject(arrival.connection, arrival.envelope_id, error.info())
        else:
            self._publisher.ack(arrival.connection, arrival.envelope_id)

    def _arrival_admission(self, arrival: HubArrival) -> Admission:
        """Decided only now: the host may have removed them while the hub was being asked."""
        if arrival.member is None:
            admission = self._gateway.admit(arrival.hello, self._state)
            assert isinstance(admission, Admission)
            return admission
        if self._hub is None or self._hub.is_banned(arrival.account):
            raise Forbidden("the host removed you from this session")
        participant_id = hub_participant_id(arrival.account)
        if (
            self._desk is not None
            and self._desk.packed
            and participant_id not in self._state.participants
        ):
            raise Conflict(HANDING_OVER)
        # A viewer without waiting: sharing the room was the host's consent. Someone already here
        # keeps the role they have.
        participant = Participant(id=participant_id, name=arrival.member.name, role=Role.VIEWER)
        return Admission(participant, self._gateway.issue(participant))

    async def _remove(self, participant_id: str, reason: str) -> None:
        self._cancel_disconnect(participant_id)
        await self._emit(ParticipantRevoked(participant_id=participant_id))
        self._publisher.disconnect(participant_id, reason)

    async def _remove_hub_people(self) -> None:
        """The room is not shared on the hub: nobody who came through it stays, whatever role the
        host gave them since."""
        for participant_id in list(self._state.participants):
            if account_of(participant_id) is not None:
                await self._remove(participant_id, NOT_SHARED)

    async def _part_hub_people(self) -> None:
        for participant_id in list(self._state.participants):
            if account_of(participant_id) is None:
                continue
            connections = self._publisher.connections_of(participant_id)
            for connection in connections:
                await self._on_disconnect(connection)
            # Parted before the close reaches them, so whoever sees it closed sees them gone.
            await self._finish_disconnect(participant_id)
            for connection in connections:
                connection.close(CANNOT_ASK)

    async def _handle(self, message: InboxMessage) -> None:
        match message:
            case Incoming(connection=connection, envelope=envelope):
                await self._on_envelope(connection, envelope)
            case Disconnected(connection=connection):
                await self._on_disconnect(connection)
            case DisconnectExpired(participant_id=participant_id):
                await self._finish_disconnect(participant_id)
            case AgentOutput(run_id=run_id, event=event):
                await self._on_agent(run_id, event)
                if self._plugins is not None:
                    self._plugins.observe(run_id, event)
            case ApprovalNeeded(approval=approval):
                await self._emit(ApprovalRequested(approval=approval))
                delay = max((approval.timeout_at - self._clock.now()).total_seconds(), 0)
                self._timers[approval.id] = asyncio.get_running_loop().call_later(
                    delay, self._inbox.put, ApprovalExpired(approval.id)
                )
                # The rules may have changed while it was on its way here.
                await self._answer_settled(actor_id=self._host.id)
            case ShellsChanged():
                await self._sync_background()
                await self._shells_ended()
            case StepsShown(steps=steps):
                await self._show_steps(steps)
            case HubSweep():
                self._ask_hub()
            case RenewTokens():
                await self._renew_tokens()
            case HubAnswered(asked=asked, answer=answer):
                await self._hub_answered(asked, answer)
            case DevicePairAnswered():
                await self._device_paired(message)
            case ChatAccepted(command=command):
                with suppress(Conflict):
                    await self._import_briefing(self._host, command)
            case BriefingReady(request=ask, text=text, as_of_seq=as_of, error=error):
                await self._emit(
                    BriefingDelivered(
                        request_id=ask.id,
                        to=ask.participant_id,
                        text=text,
                        as_of_seq=as_of,
                        update=ask.update,
                        error=error,
                    )
                )
            case Reconfigure() as change:
                await self._reconfigure(change)
            case ForeignNews() as found:
                if self._follower is not None:
                    await self._follow(self._follower, found)
            case McpUpdated():
                # A server a plugin connected brings its own env and headers to mask.
                if self._mcp is not None:
                    for secret in self._mcp.secrets():
                        self._redactor.add(secret)
                await self._sync_mcp()
            case HubQuestion(question=question):
                await self._hub_question(question)
            case HubQuestionGone(question_id=question_id):
                await self._hub_question_gone(question_id)
            case SkillsUpdated(connection=connection, error=error):
                await self._sync_skills()
                if error is not None and connection is not None:
                    self._publisher.deliver(
                        connection, ErrorRaised(code=ErrorCode.INVALID, message=error)
                    )
            case QuestionNeeded() as asked:
                await self._ask_person(asked)
            case DelegationNeeded() as needed:
                await self._hand_task(needed)
            case PeopleDropped(reply=reply, reason=reason):
                await self._drop_waiting(reply, reason)
            case PreviewRequest(target=target, title=title, reply=reply):
                try:
                    shown = await self._set_preview(target, title, AGENT_AUTHOR, by_agent=True)
                except (DomainError, ValueError) as error:
                    reply.set_exception(ToolError(str(error)))
                else:
                    if shown is not None:
                        reply.set_result(shown)
            case AppRequest(event=asked, reply=reply):
                # The host's screen is the host's: nobody else is told what is opened there.
                self._publisher.deliver_to(self._host.id, asked)
                reply.set_result(self._publisher.is_online(self._host.id))
            case BrowserRequest(event=asked, reply=reply):
                self._ask_browser(asked, reply)
            case BoardRequest(command=command, reply=reply):
                try:
                    reply.set_result(await self._board(command, AGENT_AUTHOR, privileged=True))
                except DomainError as error:
                    reply.set_exception(BoardRefused(str(error)))
            case SkillsReply(connection=connection, event=found, error=error):
                self._publisher.deliver(
                    connection,
                    found or ErrorRaised(code=ErrorCode.INVALID, message=error or "search failed"),
                )
            case AsideReply(connection=connection, event=answered):
                self._aside = False
                self._publisher.deliver(connection, answered)
            case JoinExpired(request_id=request_id):
                await self._expire_join(request_id)
            case PluginReply(command=command, invoker_id=invoker_id, text=text, ok=ok):
                replied = CommandReplied(
                    command=command,
                    invoker_id=invoker_id,
                    text=text[:MAX_REPLY_CHARS] or "(empty reply)",
                    ok=ok,
                )
                await self._emit(replied, actor_id=invoker_id)
            case PluginLineUpdate(plugin=plugin, text=text):
                await self._plugin_line(plugin, text)
            case IdleCompactionDue():
                await self._compact_while_idle()
            case WindowLearned():
                await self._sync_context(self._agent.fill())
            case PluginLineFlush(plugin=plugin):
                text = self._lines_waiting.pop(plugin, None)
                if text is not None:
                    await self._plugin_line(plugin, text)
            case PluginQuestion() as question:
                self._open_question(question)
            case PluginNotify(command=command, invoker_id=invoker_id, text=text):
                notified = PluginNotified(command=command, text=" ".join(text.split())[:200])
                self._publisher.deliver_to(invoker_id, self._redactor.scrub(notified))
            case PluginShow(command=command, invoker_id=invoker_id, title=title, text=text):
                shown = PluginShown(
                    command=command,
                    title=title.strip()[:120] or f"/{command}",
                    text=text[:MAX_SHOWN_CHARS] or "(empty)",
                )
                self._publisher.deliver_to(invoker_id, self._redactor.scrub(shown))
            case PluginPrompt() as request:
                await self._plugin_prompt(request)
            case TypingExpired(participant_id=participant_id):
                if self._typing.pop(participant_id, None) is not None:
                    await self._emit(ParticipantTyping(participant_id=participant_id, typing=False))
            case HandoverLapsed(participant_id=participant_id):
                await self._handover_lapsed(participant_id)
            case RelayStateChanged(connected=connected, reason=reason, retry_in_s=retry):
                await self._emit(RelayStatus(connected=connected, reason=reason, retry_in_s=retry))
            case HostDisplaced():
                log.warning("host.displaced", room=self._publisher.room)
                if self._on_displaced is not None:
                    self._on_displaced()
            case ApprovalExpired(approval_id=approval_id):
                self._timers.pop(approval_id, None)
                expired = approvals.expire(self._state, approval_id)
                if expired is not None:
                    await self._emit(expired)
                    self._registry.resolve(approval_id, None)
            case ApprovalPutOff(approval_id=approval_id):
                self._cancel_timer(approval_id)
                aside = approvals.put_off(self._state, approval_id, by=self._host.id)
                if aside is not None:
                    await self._emit(aside, actor_id=self._host.id)

    async def _on_envelope(self, connection: Connection, envelope: Envelope) -> None:
        try:
            command = decode_command(envelope)
            if isinstance(command, SessionHello):
                if await self._hello(connection, command, envelope.id):
                    return
            else:
                await self._dispatch(connection, envelope.token, command)
        except ValidationError as error:
            # Where and what, never the value: a refused 40 000 character prompt is not sent back.
            problems = (
                f"{'.'.join(str(part) for part in problem['loc'])}: {problem['msg']}"
                for problem in error.errors(include_url=False, include_input=False)
            )
            info = ErrorInfo(code=ErrorCode.INVALID, message="; ".join(problems))
            self._reject(connection, envelope.id, info)
        except (DomainError, ProtocolError) as error:
            self._reject(connection, envelope.id, error.info())
        except Exception:
            # Whoever asked is not left waiting; `run` logs what went wrong.
            info = ErrorInfo(
                code=ErrorCode.INTERNAL, message="the host could not do this: its log says why"
            )
            self._reject(connection, envelope.id, info)
            raise
        else:
            self._publisher.ack(connection, envelope.id)

    def _expected(self, connection: Connection) -> bool:
        """In the room, or waiting for an answer that may let it in."""
        return (
            self._publisher.participant_of(connection) is not None
            or connection.id in self._knocking
            or connection.id in self._arrivals
            or any(connection.id in waiting for waiting in self._pairing.values())
        )

    def _reject(self, connection: Connection, envelope_id: str, error: ErrorInfo) -> None:
        self._publisher.ack(connection, envelope_id, error)
        if not self._expected(connection):
            # Whoever may come in comes on a new connection; this one would only hold a place.
            connection.close("not let in")

    async def _dispatch(self, connection: Connection, token: str | None, command: Command) -> None:
        assert not isinstance(command, SessionHello), "a hello authenticates nobody yet"
        participant = self._authenticate(connection, token)
        authorize(participant.role, command)
        if connection.id in self._devices and _turns_danger_on(
            command, self._state.permission_mode
        ):
            # Checked per connection: a device and the computer are the same participant.
            raise Forbidden(
                "only the computer turns danger mode on, or lets someone write while it is on"
            )
        if self._desk is not None and (
            (self._desk.frozen and isinstance(command, NEW_WORK))
            or (self._desk.packed and not isinstance(command, AFTER_PACK))
        ):
            raise Conflict(HANDING_OVER)
        match command:
            case HistoryGet():
                records = await self._store.read(before=command.before_seq, limit=command.limit)
                for record in records:
                    self._publisher.deliver_record(connection, record)
            case PromptSubmit():
                await self._submit(participant, command)
            case ChatSend():
                posted = chat.post(
                    self._state,
                    message_id=self._ids.new("c_"),
                    author=participant,
                    command=command,
                )
                await self._emit(posted, actor_id=participant.id)
                if posted.agent_sees:
                    self._unheard.append((participant, posted.text))
            case ProposalDecide():
                await self._decide(participant, command)
            case ApprovalRespond():
                approvals.authorize_response(
                    self._state,
                    approval_id=command.approval_id,
                    decision=command.decision,
                    responder=participant,
                )
                resolved = approvals.resolve(
                    self._state,
                    approval_id=command.approval_id,
                    decision=command.decision,
                    resolved_by=participant.id,
                )
                remembered = policies.from_decision(
                    self._state, approval_id=command.approval_id, decision=command.decision
                )
                await self._emit(resolved, actor_id=participant.id)
                for tool, pattern, action in remembered:
                    if not policies.in_effect(self._state, tool, pattern, action):
                        rule = policies.add(
                            self._state,
                            rule_id=self._ids.new("pl_"),
                            tool=tool,
                            pattern=pattern,
                            action=action,
                        )
                        await self._emit(rule, actor_id=participant.id)
                self._cancel_timer(command.approval_id)
                self._registry.resolve(command.approval_id, command.decision)
                if remembered:
                    await self._answer_settled(actor_id=participant.id)
            case RunAbort():
                if self._state.run is None:
                    raise Conflict("no active run")
                self._agent.abort()
            case BackgroundStop(id=key):
                stopping = None if self._shells is None else self._shells.stop(key)
                if stopping is None:
                    raise NotFound("that command has ended already")
                self._background(stopping)
            case SessionFork(title=title, before_prompt_id=before):
                await self.fork(title=title, before_prompt_id=before, actor_id=participant.id)
            case ContextCompact():
                if self._state.run is not None:
                    self._agent.request_compaction()
                elif not self._agent.can_compact:
                    raise Conflict("nothing to compact yet")
                else:
                    run_id = self._ids.new("run_")
                    provenance = direct(participant.id, participant.role)
                    await self._emit(
                        RunStarted(run_id=run_id, prompt_id="", provenance=provenance),
                        actor_id=participant.id,
                    )
                    self._agent.compact(run_id)
            case PromptModeSet():
                await self._set_prompt_mode(command.mode, actor_id=participant.id)
            case ApproverSet():
                await self._set_approver(command, actor_id=participant.id)
            case TrustedSet():
                await self._set_trusted(command, actor_id=participant.id)
                await self._answer_settled(actor_id=participant.id)
            case HostHandoverOffer() | HostHandoverAnswer() | HostHandoverCancel():
                await self._handover_step(participant, command)
            case HostHandoverFetch() | HostHandoverReady():
                await self._handover_transfer(participant, connection, command)
            case PermissionModeSet():
                await self._set_permission_mode(command.mode, actor_id=participant.id)
                await self._answer_settled(actor_id=participant.id)
            case ChatModeSet():
                await self._set_chat_mode(command.mode, actor_id=participant.id)
            case AgentsToggle(name=name, enabled=enabled):
                if self._agents is None:
                    raise Conflict("sub-agents are not available on this host")
                try:
                    self._agents.turn(name, enabled=enabled)
                except AgentError as error:
                    raise NotFound(str(error)) from None
                await self._store.set_meta("agents_off", json.dumps(list(self._agents.off)))
                await self._sync_agents(actor_id=participant.id)
            case AgentsCreate() | AgentsRemove():
                await self._agents_command(command, actor_id=participant.id)
            case FilesRestore(before_prompt_id=before):
                await self._restore_files(before, actor_id=participant.id)
            case McpAdd() | McpRemove() | McpToggle() | McpRestart() | McpImport():
                await self._mcp_command(command, actor_id=participant.id)
            case TraceGet(run_id=wanted, everything=everything):
                await self._record_spans()
                runs = await self._store.trace_runs()
                chosen = None if everything else wanted or (runs[0].run_id if runs else None)
                spans = await self._store.read_spans(chosen) if chosen or everything else []
                if participant.role is not Role.HOST:
                    # What a model was sent holds the host's system prompt and notes; a guest sees
                    # the answers, the tool calls and the numbers.
                    spans = [
                        span.model_copy(update={"input": ""}) if span.kind is SpanKind.LLM else span
                        for span in spans
                    ]
                self._publisher.deliver(
                    connection, TraceFound(run_id=chosen, spans=tuple(spans), runs=tuple(runs))
                )
            case AgentAsk():
                if self._aside:
                    raise Conflict("the agent is answering another question, wait for it")
                self._aside = True
                self._background(self._answer_aside(connection, participant, command))
            case SkillsSearch():
                self._background(self._search_skills(connection, command.query))
            case SkillsInstall():
                try:
                    package = parse_package(command.package)
                except SkillError as error:
                    raise Invalid(str(error)) from None
                self._background(self._install_skill(connection, package, command.scope))
            case SkillsRemove():
                try:
                    await self._library().remove(command.name)
                except SkillError as error:
                    raise NotFound(str(error)) from None
                await self._sync_skills(actor_id=participant.id)
            case SkillsSwitch(name=name, on=on):
                try:
                    await self._library().switch(name, on=on)
                except SkillError as error:
                    raise NotFound(str(error)) from None
                await self._sync_skills(actor_id=participant.id)
            case CommandRun():
                await self._run_command(participant, command)
            case QuestionAnswer(question_id=question_id, answers=answers):
                answered = people.answer(self._state, participant, question_id, answers)
                await self._emit(answered, actor_id=participant.id)
                waiting = self._asking.pop(question_id, None)
                if waiting is not None and not waiting.done():
                    waiting.set_result(
                        None
                        if answered.skipped
                        else Answers(
                            answered.answers, participant.name, host=participant.role is Role.HOST
                        )
                    )
            case HelperSet(agent=label):
                changed = people.lend(self._state, participant, label, self._clock.now())
                await self._emit(changed, actor_id=participant.id)
            case DelegationAccept(delegation_id=delegation_id):
                await self._emit(
                    people.accept(self._state, participant, delegation_id), actor_id=participant.id
                )
                task = self._tasks.get(delegation_id)
                if task is not None:
                    task.emit(f"{participant.name} took it\n")
            case DelegationProgress(delegation_id=delegation_id, line=line):
                task = self._tasks.get(delegation_id)
                found = self._state.delegations.get(delegation_id)
                if task is None or found is None or found.to != participant.id:
                    raise NotFound("that task is no longer open")
                if line.strip():
                    task.emit(f"· {' '.join(line.split())[:300]}\n")
            case DelegationFinish(
                delegation_id=delegation_id, report=report, error=error, declined=declined
            ):
                finished = people.finish(
                    self._state,
                    participant,
                    delegation_id,
                    report=report,
                    error=error,
                    declined=declined,
                )
                await self._emit(finished, actor_id=participant.id)
                task = self._tasks.pop(delegation_id, None)
                if task is not None and not task.reply.done():
                    task.reply.set_result(
                        DelegationResult(finished.outcome, report, finished.error)
                    )
            case PluginAnswer(ask_id=ask_id, value=value):
                question = self._questions.get(ask_id)
                if question is None or question.invoker_id != participant.id:
                    raise NotFound("no such question, it may have timed out")
                if value is not None and question.kind != "input" and value not in question.options:
                    raise Invalid(f"answer one of: {', '.join(question.options)}")
                self._close_question(ask_id, value)
            case PluginsReload():
                await self._load_plugins(
                    self._require_plugins(), actor_id=participant.id, force=True
                )
            case PluginsCreate():
                plugins = self._require_plugins()
                try:
                    await asyncio.to_thread(plugins.create, command.name)
                except PluginError as error:
                    raise Conflict(str(error)) from None
                await self._load_plugins(plugins, actor_id=participant.id)
            case PluginsRemove():
                plugins = self._require_plugins()
                try:
                    await asyncio.to_thread(plugins.remove, command.name)
                except PluginError as error:
                    raise NotFound(str(error)) from None
                await self._load_plugins(plugins, actor_id=participant.id)
            case TypingSet():
                await self._set_typing(participant.id, typing=command.typing)
            case SelectionSet():
                await self._set_selection(participant.id, command)
            case CursorSet():
                await self._set_cursor(participant.id, command)
            case BoardOpen() | BoardDraw() | BoardMove():
                await self._board(command, participant.id, privileged=participant.role is Role.HOST)
            case PreviewSet(port=None, url=None) if self._state.preview is None:
                pass
            case PreviewSet():
                await self._set_preview(command.target(), command.title, participant.id)
            case PreviewOpen():
                preview = self._state.preview
                if preview is None or preview.id != command.preview_id:
                    raise NotFound("this preview is no longer shared")
                # A link to the host's computer is not part of what sharing a room shows.
                if (
                    preview.url is None
                    and participant.role is Role.VIEWER
                    and account_of(participant.id) is not None
                ):
                    raise Forbidden("the host's preview opens to you once you can write")
                # A site is the same address for everyone, loaded by each browser; only the host's
                # own server goes through the relay, on a link of the participant's own.
                path = (
                    preview.url
                    if preview.url is not None
                    else self._preview.grant(participant.id) + preview.path.removeprefix("/")
                )
                self._publisher.deliver(connection, PreviewOpened(preview_id=preview.id, path=path))
            case BrowserOffer():
                self._browser = connection
            case BrowserAnswer():
                waiting = self._browsing.pop(command.ask_id, None)
                # The agent may have stopped waiting; an answer that comes late is nobody's.
                if waiting is not None and not waiting.done():
                    waiting.set_result(command)
            case AttachmentFetch():
                if not await self._shown(command.attachment_id, participant.id):
                    raise NotFound("no such picture in this session")
                try:
                    data = await self._vault.read(command.attachment_id)
                except OSError:
                    raise NotFound("this picture is no longer kept") from None
                if image_type(data) is None:
                    raise NotFound("only pictures are handed out")
                self._publisher.deliver(
                    connection,
                    AttachmentData(
                        attachment_id=command.attachment_id,
                        media_type=image_type(data) or "application/octet-stream",
                        content_b64=base64.b64encode(data).decode(),
                    ),
                )
            case BoardErase():
                await self._board(command, participant.id, privileged=participant.role is Role.HOST)
            case BoardClear():
                if not command.mine and participant.role is not Role.HOST:
                    raise Forbidden("only the host clears the whole board")
                author = participant.id if command.mine else None
                if any(author in (None, s.author_id) for s in self._state.board.strokes):
                    await self._emit(
                        BoardCleared(by=participant.id, author_id=author), actor_id=participant.id
                    )
            case QueueCancel():
                await self._cancel_queued(participant, command)
            case PolicyAdd():
                added = policies.add(
                    self._state,
                    rule_id=self._ids.new("pl_"),
                    tool=command.tool,
                    pattern=command.pattern,
                    action=command.action,
                )
                await self._emit(added, actor_id=participant.id)
                await self._answer_settled(actor_id=participant.id)
            case PolicyRemove():
                await self._emit(
                    policies.remove(self._state, command.rule_id), actor_id=participant.id
                )
            case ImportLink():
                self._publisher.deliver(connection, ImportLinkShown(url=self._import_url))
            case InviteCreate():
                if command.role is Role.HOST:
                    raise Invalid("cannot invite another host")
                if command.reusable:
                    self._publisher.deliver(
                        connection, self._room_link_event(command.client_request_id)
                    )
                    return
                if command.watching:
                    invite, fresh = self._invites.watching(command.ttl_s)
                    if fresh:
                        await self._store.set_meta(
                            WATCHING, f"{invite.code} {invite.expires_at.isoformat()}"
                        )
                else:
                    invite = self._invites.create(command.role, command.ttl_s)
                self._publisher.deliver(
                    connection,
                    InviteCreated(
                        code=invite.code,
                        role=invite.role,
                        expires_at=invite.expires_at,
                        link=invite.link,
                        reusable=command.watching,
                        client_request_id=command.client_request_id,
                    ),
                )
            case GuestAgentSet(mode=mode):
                if mode is not self._state.guest_agent:
                    await self._emit(GuestAgentChanged(mode=mode), actor_id=participant.id)
            case PeerAsk(text=text, from_repo=from_repo):
                await self._peer_ask(participant, text, from_repo)
            case PeerDecide(request_id=request_id, allow=allow):
                waiting = self._state.peer_requests.get(request_id)
                if waiting is None:
                    raise NotFound("that ask is no longer open")
                await self._emit(
                    PeerResolved(
                        request_id=request_id,
                        participant_id=waiting.participant_id,
                        granted=allow,
                        decided_by=participant.id,
                    ),
                    actor_id=participant.id,
                )
                if allow:
                    await self._run_peer(waiting)
                elif self._hub_asked.pop(request_id, None) and self._hub_answers is not None:
                    await self._hub_answers.answer(request_id, "", declined=True)
            case InboxStart():
                await self._inbox_start(command)
            case TaskStart():
                await self._task_start(participant, command)
            case BriefingRequest():
                asked = briefings.request(
                    self._state,
                    participant,
                    command.focus,
                    command.update,
                    request_id=self._ids.new("b_"),
                    now=self._clock.now(),
                    limit=self._max_pending_joins,
                    last_at=self._briefing_at,
                )
                await self._emit(asked, actor_id=participant.id)
                # A briefing runs on the host's model and money. The setting names the organization:
                # someone who came by a link is not known to be in it and waits for the host.
                if (
                    self._state.briefing_sharing is BriefingSharing.ORGANIZATION
                    and account_of(participant.id) is not None
                ):
                    await self._grant_briefing(asked.request, decided_by=None)
            case BriefingDecide():
                allow = command.decision == "allow"
                waiting = self._state.briefing_requests.get(command.request_id)
                answer = briefings.decide(self._state, command.request_id, allow, participant.id)
                await self._emit(answer, actor_id=participant.id)
                if allow and waiting is not None:
                    self._start_briefing(waiting)
            case BriefingSharingSet():
                if command.mode is not self._state.briefing_sharing:
                    await self._emit(
                        BriefingSharingChanged(mode=command.mode), actor_id=participant.id
                    )
            case BriefingImport():
                await self._import_briefing(participant, command)
            case AccessRequest():
                await self._emit(
                    access.request(
                        self._state,
                        participant,
                        command.note,
                        now=self._clock.now(),
                        limit=self._max_pending_joins,
                        denied_at=self._access_denied,
                    ),
                    actor_id=participant.id,
                )
            case AccessDecide():
                allow = command.decision == "allow"
                for event in access.decide(
                    self._state, command.participant_id, allow, participant.id
                ):
                    await self._emit(event, actor_id=participant.id)
                if allow:
                    self._remember_writer(command.participant_id, writes=True)
                else:
                    asker = joins.asks_as(self._state, command.participant_id)
                    self._access_denied[asker] = self._clock.now()
            case JoinDecide():
                await self._decide_join(participant, command)
            case LinkRevoke():
                await self._revoke_link(participant)
                self._publisher.deliver(connection, self._room_link_event())
            case AdmissionSet():
                changed = joins.set_admission(self._state, command.mode)
                if changed is not None:
                    await self._emit(changed, actor_id=participant.id)
            case ParticipantSetRole():
                self._require_guest(command.participant_id)
                if command.role is Role.HOST:
                    raise Invalid("only a handover makes someone the host")
                await self._emit(
                    ParticipantRoleChanged(
                        participant_id=command.participant_id, role=command.role
                    ),
                    actor_id=participant.id,
                )
                self._remember_writer(
                    command.participant_id, writes=command.role is Role.PARTICIPANT
                )
            case ParticipantRevoke():
                self._require_guest(command.participant_id)
                await self._emit(
                    ParticipantRevoked(participant_id=command.participant_id),
                    actor_id=participant.id,
                )
                await self._ban(command.participant_id)
                self._remember_writer(command.participant_id, writes=False)
                self._publisher.disconnect(command.participant_id, "access revoked")
            case FileAttach():
                await self._attach(participant, command)

    async def _hello(self, connection: Connection, hello: SessionHello, envelope_id: str) -> bool:
        """True when the hello is answered later, once the hub has been asked."""
        if self._expected(connection):
            raise Conflict("this connection has already said who it is")
        if hello.client.kind == "takeover" and handovers.is_older(
            hello.client.version, than=__version__
        ):
            # It would not know every event of this log, and find out with the session half moved.
            raise Forbidden(
                f"this session runs on Plural {__version__}: update Plural on that computer, "
                "then take the host over again"
            )
        if hello.token is None and self._desk is not None and self._desk.packed:
            # Someone new now would be unknown to the successor. Refused before an invite is spent.
            raise Conflict(HANDING_OVER)
        if (
            hello.token is None
            and hello.device is None
            and hello.hub is None
            and joins.is_full(self._state, self._max_participants)
        ):
            # Before an invite is spent, and before the host is asked for nothing.
            raise TryLater(NO_ROOM)
        if hello.device is not None:
            # Before the hub: a device's own key decides, and a hub that is down keeps nobody out.
            return await self._device_hello(connection, hello, envelope_id)
        if hello.hub is not None:
            if self._hub is None:
                raise Forbidden("this session is not shared on the hub")
            member = self._hub.admit(hello.hub)
            self._hold(HubArrival(connection, envelope_id, hello, member.account, member))
            return True
        admission = self._gateway.admit(hello, self._state)
        if (
            isinstance(admission, Admission)
            and (account := account_of(admission.participant.id)) is not None
        ):
            self._hold(HubArrival(connection, envelope_id, hello, account, None))
            return True
        fresh = isinstance(admission, NeedsApproval) or admission.token != hello.token
        if fresh and self._desk is not None and self._desk.packed:
            # A token given out now would be unknown to the successor.
            raise Conflict(HANDING_OVER)
        if isinstance(admission, NeedsApproval):
            await self._knock(connection, admission)
            return False
        # After a handover the old host may have written events this log has other ones for, so a
        # client that has not seen the move cannot be caught up from its `since`.
        since = hello.since if hello.handovers == self._state.handovers else None
        await self._welcome(connection, admission, since=since)
        return False

    async def _device_hello(
        self, connection: Connection, hello: SessionHello, envelope_id: str
    ) -> bool:
        """A device with host rights on this computer joins as the host (ADR 0039). True when the
        hello is answered later: a new device of the host's waits for a yes at the computer."""
        assert hello.device is not None
        transcript = connection.transcript
        if transcript is None:
            raise Unauthorized("a device proves itself only on an encrypted connection")
        key = hello.device.key
        if not device_proof.proves(key, transcript, hello.device.signature):
            raise Unauthorized("the device did not prove its key")
        # Checked once: a pass is spent when it is checked.
        member = self._hub.admit(hello.hub) if hello.hub is not None and self._hub else None
        since = hello.since if hello.handovers == self._state.handovers else None
        device = (await self._device_list()).device(key)
        if device is not None and device.valid(self._clock.now()):
            # A pass that names someone else: the device is in another person's browser.
            if member is not None and device.account not in (None, member.account):
                raise Unauthorized("this device was paired under another account")
            await self._admit_device(connection, key, since)
            return False
        if member is None:
            raise Unauthorized(NOT_PAIRED)
        if member.account != self._hub_owner():
            # Anyone else's key says nothing here: they come in as the hub lets them.
            self._hold(HubArrival(connection, envelope_id, hello, member.account, member))
            return True
        waiting = self._pairing.get(key)
        self._publisher.deliver(connection, JoinPending(device=True))
        if waiting is not None:
            waiting[connection.id] = (connection, envelope_id, since)
            return True
        self._pairing[key] = {connection.id: (connection, envelope_id, since)}
        name = joins.shown_name(hello.device.name)
        self._background(self._ask_to_pair(key, name or "device", member.account))
        return True

    def _hub_owner(self) -> str | None:
        return self._hub.owner if self._hub is not None else None

    async def _ask_to_pair(self, key: str, name: str, account: str) -> None:
        answer = partial(DevicePairAnswered, key)
        if self._confirm is None or self._data_dir is None:
            self._inbox.put(answer(False, "this host cannot ask: pair from the computer"))
            return
        try:
            allowed = await self._confirm.ask(
                f'New device: "{name}" ({key[:8]}). Give it host rights on this computer? It '
                "will be you in every session here and can control Plural, but cannot turn on "
                "danger mode. The name is what the device says it is: allow it only if your "
                f"device shows {key[:8]}."
            )
        except ConfirmUnavailable as error:
            self._inbox.put(answer(False, str(error)))
            return
        if allowed:
            try:
                await asyncio.to_thread(
                    RemoteStore(self._data_dir).add_device, key, name, account=account
                )
            except RemoteStoreError as error:
                self._inbox.put(answer(False, str(error)))
                return
        self._inbox.put(answer(allowed))

    async def _device_paired(self, answer: DevicePairAnswered) -> None:
        # Connections that left while asked are gone from here; the pairing itself stands.
        for connection, envelope_id, since in self._pairing.pop(answer.key, {}).values():
            try:
                if not answer.allowed:
                    raise Unauthorized(
                        answer.unavailable or "the computer did not give this device host rights"
                    )
                await self._admit_device(connection, answer.key, since)
            except DomainError as error:
                self._reject(connection, envelope_id, error.info())
            else:
                self._publisher.ack(connection, envelope_id)

    async def _admit_device(self, connection: Connection, key: str, since: int | None) -> None:
        admission = self._gateway.admit_device(key, self._state)
        await self._welcome(connection, admission, since=since)
        self._devices[connection.id] = (connection, key)
        if self._data_dir is not None:
            self._background(asyncio.to_thread(RemoteStore(self._data_dir).seen, key))
        if not self._watching_devices:
            self._watching_devices = True
            self._background(self._watch_devices())

    async def _device_list(self) -> RemoteState:
        if self._data_dir is None:
            return RemoteState()
        try:
            return await asyncio.to_thread(RemoteStore(self._data_dir).load)
        except RemoteStoreError:
            log.warning("devices.list_unreadable")
            return RemoteState()

    async def _watch_devices(self) -> None:
        """Closes a device's connections once it is revoked or lapses. The list is a file the
        daemon and `plural remote` change, so a change shows in its time; it is read again when it
        changed, and every `DEVICE_RECHECK_S` for the ones that lapse."""
        store = RemoteStore(self._data_dir) if self._data_dir is not None else None
        seen, checked = None, 0.0
        try:
            while self._devices:
                await asyncio.sleep(DEVICE_POLL_S)
                changed = await asyncio.to_thread(store.changed_at) if store else None
                now = asyncio.get_running_loop().time()
                if changed == seen and now - checked < DEVICE_RECHECK_S:
                    continue
                seen, checked = changed, now
                devices = await self._device_list()
                for connection_id, (connection, key) in list(self._devices.items()):
                    device = devices.device(key)
                    if device is None or not device.valid(self._clock.now()):
                        self._devices.pop(connection_id, None)
                        connection.close(NOT_PAIRED)
        finally:
            self._watching_devices = False

    def _hold(self, arrival: HubArrival) -> None:
        self._arrivals[arrival.connection.id] = arrival
        self._ask_hub()

    async def _welcome(
        self, connection: Connection, admission: Admission, *, since: int | None
    ) -> None:
        participant_id = admission.participant.id
        known = self._state.participants.get(participant_id)
        self._cancel_disconnect(participant_id)
        joins.take_place(self._state, known or admission.participant, limit=self._max_participants)
        known = known or admission.participant
        if (
            known.role is Role.VIEWER
            and self._state.permission_mode is not PermissionMode.DANGER
            and self._writes(participant_id)
        ):
            # The host let them write in another room of this channel. Never into danger, where a
            # writer's commands run unasked: there the host lets them in itself.
            if participant_id in self._state.participants:
                await self._emit(
                    ParticipantRoleChanged(participant_id=participant_id, role=Role.PARTICIPANT),
                    actor_id=self._host.id,
                )
                known = self._state.participants[participant_id]
            else:
                known = known.model_copy(update={"role": Role.PARTICIPANT})
        if self._gateway.remember(admission.token):
            await self._store.set_meta("issued_tokens", json.dumps(self._gateway.issued))
        await self._sync_sealed(participant_id, joining=connection)
        if not known.connected:
            joined = known.model_copy(update={"connected": True, "sealed": connection.sealed})
            await self._emit(ParticipantJoined(participant=joined), actor_id=participant_id)
        self._publisher.bind(connection, participant_id)
        welcome = SessionWelcome(
            room=self._publisher.room,
            token=admission.token,
            participant=self._state.participants[participant_id],
            base_policy=policies.to_views(self._gate.policy.rules, prefix="base"),
            agent=self._agent_label,
            sandbox=self._sandbox,
        )
        self._publisher.deliver(connection, welcome)
        missed = [] if since is None else await self._store.read(after=since)
        if since is None or len(missed) > MAX_CATCH_UP:
            snapshot = SessionSnapshot(
                state=visibility.state_for(self._state, participant_id),
                streaming=dict(self._streaming),
                typing=tuple(self._typing),
            )
            self._publisher.deliver(connection, snapshot)
            return
        for record in missed:
            self._publisher.deliver_record(connection, record)
        self._publisher.deliver(
            connection,
            SessionLive(streaming=dict(self._streaming), typing=tuple(self._typing)),
        )

    def _room_link_event(self, client_request_id: str | None = None) -> InviteCreated:
        return InviteCreated(
            code=self._link.code,
            role=Role.PARTICIPANT,
            expires_at=None,
            link=self._link.link,
            reusable=True,
            client_request_id=client_request_id,
        )

    def _refuse(self, connection: Connection, reason: str) -> None:
        self._publisher.deliver(connection, JoinRefused(reason=reason))
        connection.close(reason)

    async def _knock(self, connection: Connection, need: NeedsApproval) -> None:
        try:
            asked = joins.request(
                self._state,
                request_id=self._ids.new("j_"),
                name=need.name,
                client=need.client,
                now=self._clock.now(),
                limit=self._max_pending_joins,
            )
        except Conflict as error:
            raise TryLater(str(error)) from error
        await self._emit(asked)
        request_id = asked.request.id
        timer = asyncio.get_running_loop().call_later(
            self._join_timeout_s, self._inbox.put, JoinExpired(request_id)
        )
        self._knocking[connection.id] = Knock(request_id, connection, need, timer)
        self._publisher.deliver(connection, JoinPending(waiting=len(self._knocking)))

    def _take_knock(self, request_id: str) -> Knock | None:
        for connection_id, knock in self._knocking.items():
            if knock.request_id == request_id:
                knock.timer.cancel()
                return self._knocking.pop(connection_id)
        return None

    async def _decide_join(self, host: Participant, command: JoinDecide) -> None:
        decision = {
            "allow": JoinDecision.ALLOW,
            "viewer": JoinDecision.VIEWER,
            "deny": JoinDecision.DENY,
        }[command.decision]
        resolved = joins.resolve(self._state, command.request_id, decision, host.id)
        newcomer = any(
            knock.request_id == command.request_id and knock.need.person is None
            for knock in self._knocking.values()
        )
        if (
            newcomer
            and decision is not JoinDecision.DENY
            and joins.is_full(self._state, self._max_participants)
        ):
            # They go on waiting: only the host can make room.
            raise Conflict("the session is full: someone has to leave before they can come in")
        knock = self._take_knock(command.request_id)
        await self._emit(resolved, actor_id=host.id)
        if knock is None:
            return
        if decision is JoinDecision.DENY:
            self._refuse(knock.connection, "the host did not let you in")
            return
        role = Role.VIEWER if decision is JoinDecision.VIEWER else Role.PARTICIPANT
        person = knock.need.person
        back = None if person is None else self._state.participants.get(person.id)
        if back is not None and back.role is not role:
            await self._emit(
                ParticipantRoleChanged(participant_id=back.id, role=role), actor_id=host.id
            )
            back = self._state.participants[back.id]
        admission = (
            Admission(back, self._gateway.issue(back))
            if back is not None
            else self._gateway.admit_approved(knock.need.name, role)
        )
        try:
            await self._welcome(knock.connection, admission, since=None)
        except DomainError as error:
            self._refuse(knock.connection, str(error))

    async def _expire_join(self, request_id: str) -> None:
        knock = self._take_knock(request_id)
        if request_id not in self._state.join_requests:
            return
        await self._emit(joins.resolve(self._state, request_id, JoinDecision.EXPIRED, None))
        if knock is not None:
            self._refuse(knock.connection, "the host did not answer in time, ask them again")

    async def _revoke_link(self, host: Participant) -> None:
        code = self._link.rotate()
        await self._store.set_meta("room_link", code)
        self._invites.withdraw()
        await self._store.set_meta(WATCHING, "")
        for request_id in list(self._state.join_requests):
            knock = self._take_knock(request_id)
            await self._emit(
                joins.resolve(self._state, request_id, JoinDecision.REVOKED, host.id),
                actor_id=host.id,
            )
            if knock is not None:
                self._refuse(knock.connection, "this room link was withdrawn by the host")

    def _authenticate(self, connection: Connection, token: str | None) -> Participant:
        if token is None:
            raise Unauthorized("token required")
        device = self._devices.get(connection.id)
        bound = self._publisher.participant_of(connection)
        participant = self._gateway.identify(
            token, self._state, device=device[1] if device else None, bound=bound
        )
        if bound is None:
            raise Unauthorized("this connection has not joined the session, reconnect")
        if bound != participant.id:
            raise Unauthorized("token is bound to another connection")
        return participant

    async def _submit(
        self,
        participant: Participant,
        command: PromptSubmit,
        *,
        via: str | None = None,
        display: str | None = None,
        from_hook: bool = False,
    ) -> None:
        if via is None and command.text.startswith(SKILL_COMMAND):
            try:
                name, args, text = await self._library().expand(command.text)
            except SkillError as error:
                raise NotFound(str(error)) from None
            # The room sees what was typed; the agent gets the skill's instructions too.
            command = command.model_copy(update={"text": text})
            via, display = f"skill:{name}", args or f"{SKILL_COMMAND}{name}"
        if command.read_only and self._state.run is not None:
            # Joined to a run that is going, it would make that run read-only too.
            raise Conflict("a read-only prompt needs a session that is not running")
        if participant.role is Role.HOST or self._state.prompt_mode is PromptMode.OPEN:
            proposals.ensure_attachments(self._state, command.attachments)
            await self._accept(
                participant,
                text=command.text,
                delivery=command.delivery,
                attachments=command.attachments,
                provenance=direct(participant.id, participant.role).model_copy(
                    update={"read_only": command.read_only}
                ),
                via=via,
                display=display,
                from_hook=from_hook,
                client_request_id=command.client_request_id,
            )
            return
        if command.read_only:
            # A proposal the host approves runs as any other; the limit would be lost on the way.
            raise Conflict("a read-only prompt cannot wait as a proposal in this room")
        # A proposal shows the host the whole text it approves, so the short display is dropped.
        created = proposals.submit(
            self._state, proposal_id=self._ids.new("pr_"), author_id=participant.id, command=command
        )
        await self._emit(created, actor_id=participant.id)

    async def _reconfigure(self, change: Reconfigure) -> None:
        if self._state.run is not None:
            change.reply.set_exception(
                Conflict("the agent is busy, wait for the current run to end")
            )
            return
        self._agent.swap_provider(
            change.provider, context_window=change.context_window, helper=change.helper
        )
        for secret in change.secrets:
            self._redactor.add(secret)
        self._agent_label = change.label
        self._fast_label = change.helper_label
        log.info("agent.models", main=change.label, fast=change.helper_label)
        if change.label != self._state.agent or change.helper_label != self._state.fast_agent:
            await self._emit(
                AgentChanged(agent=change.label, fast=change.helper_label), actor_id=self._host.id
            )
        await self._sync_context(self._agent.fill())
        self._background(self._learn_window())
        change.reply.set_result(None)

    async def _set_selection(self, participant_id: str, command: SelectionSet) -> None:
        if command.selection is None:
            if participant_id not in self._selecting:
                return
            self._selecting.discard(participant_id)
        else:
            self._selecting.add(participant_id)
        await self._emit(
            ParticipantSelected(participant_id=participant_id, selection=command.selection)
        )

    async def _board(
        self,
        command: BoardOpen | BoardDraw | BoardMove | BoardErase,
        author_id: str,
        *,
        privileged: bool,
    ) -> str:
        """Applies a board change by a participant or the agent; a new mark returns its id.

        The privileged (the host, or the agent working for the room) change anyone's marks.
        """
        match command:
            case BoardOpen():
                # Opening again shows the board to everyone again; closing twice says nothing.
                if command.open or self._state.board.open:
                    await self._emit(
                        BoardOpened(open=command.open, by=author_id), actor_id=author_id
                    )
                return ""
            case BoardDraw():
                _check_points(command.kind, command.points)
                if (command.kind is BoardShape.TEXT) != bool(command.text):
                    raise Invalid("a text needs its words, and only a text carries words")
                if (command.kind is BoardShape.IMAGE) != (command.image is not None):
                    raise Invalid("an image needs its attachment, and only an image has one")
                if command.image is not None:
                    await self._require_picture(command.image)
                stroke = BoardStroke(
                    id=self._ids.new("st_"),
                    author_id=author_id,
                    kind=command.kind,
                    text=command.text,
                    image=command.image,
                    color=command.color,
                    width=command.width,
                    points=tuple(round(point, BOARD_DECIMALS) for point in command.points),
                )
                await self._emit(BoardStroked(stroke=stroke), actor_id=author_id)
                return stroke.id
            case BoardMove():
                stroke = self._stroke(command.stroke_id, author_id, privileged=privileged)
                _check_points(stroke.kind, command.points)
                if stroke.kind not in (BoardShape.PEN, BoardShape.ERASE) and len(
                    command.points
                ) != len(stroke.points):
                    raise Invalid("a move keeps the mark's points")
                points = tuple(round(point, BOARD_DECIMALS) for point in command.points)
                await self._emit(BoardMoved(stroke_id=stroke.id, points=points), actor_id=author_id)
                return stroke.id
            case BoardErase():
                stroke = self._stroke(command.stroke_id, author_id, privileged=privileged)
                await self._emit(BoardErased(stroke_id=stroke.id), actor_id=author_id)
                return stroke.id

    def _stroke(self, stroke_id: str, author_id: str, *, privileged: bool) -> BoardStroke:
        stroke = next((s for s in self._state.board.strokes if s.id == stroke_id), None)
        if stroke is None:
            raise NotFound(f"no mark {stroke_id} on the board")
        if stroke.author_id != author_id and not privileged:
            raise Forbidden("only the host changes someone else's drawing")
        return stroke

    def _ask_browser(
        self, asked: BrowserAsked, reply: "asyncio.Future[BrowserAnswer | None]"
    ) -> None:
        app = self._browser
        if app is None or self._publisher.participant_of(app) != self._host.id:
            reply.set_result(None)
            return
        # Those the agent no longer waits for go as new ones come.
        self._browsing = {id: one for id, one in self._browsing.items() if not one.done()}
        self._browsing[asked.ask_id] = reply
        self._publisher.deliver(app, asked)

    async def _set_preview(
        self,
        target: PreviewTarget | None,
        title: str | None,
        actor_id: str,
        *,
        by_agent: bool = False,
    ) -> PreviewView | None:
        """Points everyone's preview at the host's server or a site; a new one ends the old links.
        Only a port reaches the proxy: a site is never fetched by the host or the relay."""
        match target:
            case LocalTarget(port=port, path=path):
                preview = PreviewView(
                    id=self._ids.new("pv_"),
                    port=port,
                    path=path,
                    title=(title or target.address)[:PREVIEW_TITLE_CHARS],
                    by_agent=by_agent,
                )
            case SiteTarget(url=url, host=host):
                preview = PreviewView(
                    id=self._ids.new("pv_"),
                    url=url,
                    title=(title or host)[:PREVIEW_TITLE_CHARS],
                    by_agent=by_agent,
                )
            case None:
                preview = None
        self._preview.share(preview.port if preview is not None else None)
        await self._emit(PreviewChanged(preview=preview), actor_id=actor_id)
        return preview

    def board(self) -> tuple[BoardView, dict[str, str]]:
        """The board and the names of everyone who drew on it, for the agent to look at."""
        names = {pid: p.name for pid, p in self._state.participants.items()}
        return self._state.board, names

    async def _require_picture(self, attachment_id: str) -> None:
        if attachment_id not in self._state.attachments:
            raise NotFound("no such attachment")
        if image_type(await self._vault.read(attachment_id)) is None:
            raise Invalid("only a picture goes on the board as an image")

    async def _set_cursor(self, participant_id: str, command: CursorSet) -> None:
        if command.cursor is None:
            if participant_id not in self._pointing:
                return
            self._pointing.discard(participant_id)
        else:
            self._pointing.add(participant_id)
        await self._emit(ParticipantCursor(participant_id=participant_id, cursor=command.cursor))

    async def _set_typing(self, participant_id: str, *, typing: bool) -> None:
        timer = self._typing.pop(participant_id, None)
        if timer is not None:
            timer.cancel()
        if typing:
            self._typing[participant_id] = asyncio.get_running_loop().call_later(
                self._typing_ttl_s, self._inbox.put, TypingExpired(participant_id)
            )
            if timer is None:
                await self._emit(ParticipantTyping(participant_id=participant_id, typing=True))
        elif timer is not None:
            await self._emit(ParticipantTyping(participant_id=participant_id, typing=False))

    async def _cancel_queued(self, participant: Participant, command: QueueCancel) -> None:
        entry = next(
            (queued for queued in self._state.queue if queued.prompt_id == command.prompt_id), None
        )
        if entry is None:
            raise NotFound(f"queued prompt {command.prompt_id}")
        if participant.role is not Role.HOST and entry.author_id != participant.id:
            raise Forbidden("only the author or the host can cancel a queued prompt")
        if not self._agent.cancel_pending(command.prompt_id):
            raise Conflict("the prompt has already reached the agent")
        await self._emit(
            PromptDequeued(prompt_id=command.prompt_id, reason=DequeueReason.CANCELLED),
            actor_id=participant.id,
        )

    async def _withdraw_prompts(self, participant_id: str) -> None:
        """What they asked before they lost the right to ask, and the agent has not begun."""
        for queued in self._state.queue:
            if queued.author_id == participant_id and self._agent.cancel_pending(queued.prompt_id):
                await self._emit(
                    PromptDequeued(prompt_id=queued.prompt_id, reason=DequeueReason.CANCELLED),
                    actor_id=self._host.id,
                )

    async def _set_prompt_mode(self, mode: PromptMode, *, actor_id: str) -> None:
        if mode is not self._state.prompt_mode:
            await self._emit(PromptModeChanged(mode=mode), actor_id=actor_id)

    async def _take_the_seat(self) -> None:
        """A host that was handed the room writes down that it was, once, before anything else."""
        moved = self._handed_over
        if moved is None:
            return
        person = self._state.participants.get(moved.participant_id)
        if person is not None and person.role is Role.PARTICIPANT:
            await self._emit(moved, actor_id=self._host.id)

    async def _handover_step(
        self,
        participant: Participant,
        command: HostHandoverOffer | HostHandoverAnswer | HostHandoverCancel,
    ) -> None:
        desk = self._desk
        if desk is None:
            raise Conflict("this host cannot be handed over")
        match command:
            case HostHandoverOffer(participant_id=person_id):
                desk.require_allowed()
                offered = handovers.offer(self._state, participant_id=person_id)
                desk.begin(offered.participant_id)
                await self._emit(offered, actor_id=participant.id)
                self._arm_handover(OFFER_TTL.total_seconds(), offered.participant_id)
            case HostHandoverAnswer(accept=False):
                handovers.successor(self._state, participant)
                await self._end_handover(HandoverEnd.DECLINED, actor_id=participant.id)
            case HostHandoverAnswer(seal_key=seal_key, host_key=host_key):
                accepted = handovers.accept(self._state, participant)
                desk.accept(seal_key=seal_key, host_key=host_key)
                await self._emit(accepted, actor_id=participant.id)
                self._arm_handover(OFFER_TTL.total_seconds(), participant.id)
            case HostHandoverCancel():
                if self._state.handover is None:
                    raise Conflict("nobody is being handed the host")
                if participant.role is not Role.HOST:
                    handovers.successor(self._state, participant)
                await self._end_handover(HandoverEnd.CANCELLED, actor_id=participant.id)

    async def _handover_transfer(
        self,
        participant: Participant,
        connection: Connection,
        command: HostHandoverFetch | HostHandoverReady,
    ) -> None:
        desk = self._desk
        if desk is None:
            raise Conflict("this host cannot be handed over")
        handovers.successor(self._state, participant)
        match command:
            case HostHandoverFetch(part=index):
                # A successor that keeps asking is still there, also while the agent is busy.
                if desk.frozen and not desk.granted:
                    self._arm_handover(OFFER_TTL.total_seconds(), participant.id)
                chunk = await desk.part(self._state, self._store, index)
                self._publisher.deliver(connection, chunk)
            case HostHandoverReady():
                self._publisher.deliver(connection, desk.grant())
                # Past this the host waits to be displaced; if it is not, the successor failed.
                self._arm_handover(GRANT_PATIENCE.total_seconds(), participant.id)

    def _arm_handover(self, seconds: float, participant_id: str) -> None:
        self._disarm_handover()
        self._handover_timer = asyncio.get_running_loop().call_later(
            seconds, self._inbox.put, HandoverLapsed(participant_id)
        )

    def _disarm_handover(self) -> None:
        if self._handover_timer is not None:
            self._handover_timer.cancel()
            self._handover_timer = None

    async def _end_handover(self, reason: HandoverEnd, *, actor_id: str | None = None) -> None:
        # Neither declining nor cancelling can revoke a grant the relay may still accept.
        if self._desk is not None and self._desk.granted and reason is not HandoverEnd.EXPIRED:
            raise Conflict("the handover is finishing; it ends by itself if it fails")
        self._disarm_handover()
        if self._desk is not None:
            self._desk.reset()
        if (ended := handovers.end(self._state, reason)) is not None:
            await self._emit(ended, actor_id=actor_id)
        # What ended while the room was frozen has waited for this.
        await self._shells_ended()

    async def _handover_lapsed(self, participant_id: str) -> None:
        offer = self._state.handover
        if offer is None or offer.participant_id != participant_id:
            return
        log.warning("host.handover_lapsed", room=self._publisher.room, successor=participant_id)
        await self._end_handover(HandoverEnd.EXPIRED)

    async def _answer_settled(self, *, actor_id: str) -> None:
        """Lets go on what waits for an answer the host has just given for all such calls."""
        for approval_id in self._gate.settled():
            if approval_id not in self._state.approvals:
                continue
            once = ApprovalDecision.ONCE
            resolved = approvals.resolve(
                self._state, approval_id=approval_id, decision=once, resolved_by=actor_id
            )
            await self._emit(resolved, actor_id=actor_id)
            self._cancel_timer(approval_id)
            self._registry.resolve(approval_id, once)

    async def _set_approver(self, command: ApproverSet, *, actor_id: str) -> None:
        person = self._state.participants.get(command.participant_id)
        if person is None:
            raise NotFound(f"participant {command.participant_id}")
        if command.enabled and person.role is not Role.PARTICIPANT:
            raise Invalid("only a participant who can write can be an approver")
        if (person.id in self._state.approvers) is not command.enabled:
            await self._emit(
                ApproverChanged(participant_id=person.id, enabled=command.enabled),
                actor_id=actor_id,
            )

    async def _set_trusted(self, command: TrustedSet, *, actor_id: str) -> None:
        person = self._state.participants.get(command.participant_id)
        if person is None:
            raise NotFound(f"participant {command.participant_id}")
        if command.enabled and person.role is not Role.PARTICIPANT:
            raise Invalid("only a participant who can write can be trusted")
        if command.enabled and not person.connected:
            raise Invalid("only someone in the room can be trusted")
        if (person.id in self._state.trusted) is not command.enabled:
            await self._emit(
                TrustedChanged(participant_id=person.id, enabled=command.enabled),
                actor_id=actor_id,
            )

    async def _set_chat_mode(self, mode: ChatMode, *, actor_id: str) -> None:
        if mode is not self._state.chat_mode:
            await self._emit(ChatModeChanged(mode=mode), actor_id=actor_id)

    async def restore_permission_mode(self, mode: PermissionMode) -> None:
        """Puts back the mode the session had before one task changed it, once `run` is over.
        Written in any case: `run` may have been stopped between the record of a mode and its
        state."""
        await self._emit(PermissionModeChanged(mode=mode), actor_id=self._host.id)

    async def _set_permission_mode(self, mode: PermissionMode, *, actor_id: str) -> None:
        if mode is PermissionMode.SANDBOX and not self._sandbox:
            raise Conflict("this computer cannot keep commands in a sandbox")
        if mode is not self._state.permission_mode:
            await self._emit(PermissionModeChanged(mode=mode), actor_id=actor_id)

    def _library(self) -> SkillLibrary:
        if self._skills is None:
            raise Conflict("skills are not available on this host")
        return self._skills

    def _background(self, job: Coroutine[None, None, None]) -> None:
        task = asyncio.create_task(job)
        self._jobs.add(task)
        task.add_done_callback(self._jobs.discard)

    async def _answer_aside(
        self, connection: Connection, asker: Participant, command: AgentAsk
    ) -> None:
        text, problem = "", None
        try:
            answer = await self._agent.ask(
                command.question,
                history=True,
                main=True,
                provenance=direct(asker.id, asker.role),
            )
            text = self._redactor.redact(answer)
        except AskFailed as error:
            problem = str(error)
        except Exception:
            log.exception("host.aside_failed")
            problem = "the agent could not answer"
        answered = AgentAnswered(request_id=command.request_id, text=text, problem=problem)
        self._inbox.put(AsideReply(connection, answered))

    async def _search_skills(self, connection: Connection, query: str) -> None:
        try:
            hits = await self._library().search(query)
        except (SkillError, DomainError) as error:
            self._inbox.put(SkillsReply(connection, error=str(error)))
        else:
            self._inbox.put(SkillsReply(connection, SkillsFound(query=query, hits=hits)))

    async def _install_skill(
        self, connection: Connection, package: Package, scope: SkillScope
    ) -> None:
        try:
            await self._library().install(package, scope)
        except (SkillError, DomainError) as error:
            self._inbox.put(SkillsUpdated(connection, error=str(error)))
        except Exception:
            log.exception("actor.skill_install_failed", package=str(package))
            self._inbox.put(SkillsUpdated(connection, error=f"could not install {package}"))
        else:
            self._inbox.put(SkillsUpdated(connection))

    async def _mcp_command(
        self, command: McpAdd | McpRemove | McpToggle | McpRestart | McpImport, *, actor_id: str
    ) -> None:
        if self._mcp is None:
            raise Conflict("MCP is not available on this host")
        try:
            match command:
                case McpAdd():
                    if bool(command.command) == bool(command.url):
                        raise Invalid("give either a command to launch or a URL")
                    spec = ServerSpec(
                        command=command.command,
                        args=list(command.args),
                        url=command.url,
                        env=dict(command.env),
                        headers=dict(command.headers),
                    )
                    await self._mcp.add(command.name, spec, command.scope)
                case McpRemove():
                    await self._mcp.remove(command.name)
                case McpToggle():
                    await self._mcp.toggle(
                        command.name, enabled=command.enabled, digest=command.digest
                    )
                case McpRestart():
                    await self._mcp.restart(command.name)
                case McpImport():
                    if not await self._mcp.import_servers():
                        raise NotFound("no new MCP servers in Claude Code or Cursor settings")
        except McpError as error:
            raise Invalid(str(error)) from None
        for secret in self._mcp.secrets():
            self._redactor.add(secret)
        await self._sync_mcp(actor_id=actor_id)

    async def _agents_command(self, command: AgentsCreate | AgentsRemove, *, actor_id: str) -> None:
        if self._agents is None:
            raise Conflict("sub-agents are not available on this host")
        try:
            match command:
                case AgentsCreate():
                    spec = AgentSpec(
                        name=command.name,
                        description=" ".join(command.description.split()),
                        prompt=command.prompt,
                        role=command.model,
                        tools=agent_tools(", ".join(command.tools)),
                    )
                    await asyncio.to_thread(self._agents.create, spec, command.scope)
                case AgentsRemove():
                    await asyncio.to_thread(self._agents.remove, command.name)
        except AgentError as error:
            raise Invalid(str(error)) from None
        await self._sync_agents(actor_id=actor_id)

    async def _sync_agents(self, *, actor_id: str | None = None) -> None:
        if self._agents is None:
            return
        agents = self._agents.views()
        if agents != self._state.agents:
            await self._emit(AgentsChanged(agents=agents), actor_id=actor_id or self._host.id)

    async def _sync_mcp(self, *, actor_id: str | None = None) -> None:
        if self._mcp is None:
            return
        servers = self._mcp.views()
        if servers != self._state.mcp:
            await self._emit(McpChanged(servers=servers), actor_id=actor_id or self._host.id)

    async def _record_spans(self) -> None:
        # The trace is about the run: losing a part of it neither stops the run nor its end.
        try:
            await self._save_spans()
        except Exception:
            log.exception("actor.spans_not_stored")

    async def _save_spans(self) -> None:
        """Store what the run did since the last look, named by this host's run, models and
        people: the loop knows roles and spans, not who prompted or which model a role is."""
        spans = self._agent.take_spans()
        if not spans:
            return
        run = self._state.run
        run_id = run.id if run is not None else self._span_run
        self._span_run = run_id
        models = {"main": self._agent_label, "fast": self._fast_label or self._agent_label}
        prompter = run.provenance.initiator_id if run is not None else None
        named: list[Span] = []
        for span in spans:
            actor = (
                self._host.id
                if span.kind is SpanKind.APPROVAL
                else prompter
                if span.parent_id is None
                else None
            )
            kept = span.model_copy(
                update={
                    "run_id": run_id,
                    "model": models.get(span.model, span.model),
                    "actor_id": actor or span.actor_id,
                }
            )
            # Stored as the room would see it: no secrets, in the subject of a call either.
            named.append(self._redactor.scrub(kept))
        await self._store.save_spans(named)

    async def _record_usage(self) -> None:
        models = {"main": self._agent_label, "fast": self._fast_label or self._agent_label}
        lines = tuple(
            UsageLine(
                role=spend.role,
                model=models.get(spend.role, spend.role),
                agent=spend.who,
                uses=spend.uses,
                usage=spend.usage,
            )
            for spend in self._agent.take_spending()
        )
        if lines:
            try:
                await self._emit(UsageRecorded(lines=lines))
            except Exception:
                # As with the trace: the run ends all the same.
                log.exception("actor.usage_not_stored")

    async def _learn_window(self) -> None:
        """Asks a service over the network, so the room does not wait for it."""
        if await self._agent.learn_window():
            self._inbox.put(WindowLearned())

    async def _sync_context(self, fill: agent.ContextFill) -> None:
        context = ContextView(
            tokens=fill.tokens,
            window=fill.window,
            compact_at=fill.compact_at,
            parts=fill.parts,
            hit=fill.hit,
            window_known=fill.window_known,
        )
        if context != self._state.context:
            await self._emit(ContextUsage(context=context))

    async def _sync_skills(self, *, actor_id: str | None = None) -> None:
        if self._skills is None:
            return
        views = self._skills.views()
        if views == self._state.skills:
            return
        before = {skill.name for skill in self._state.skills}
        after = {skill.name for skill in views}
        changed = SkillsChanged(
            skills=views, added=tuple(sorted(after - before)), removed=tuple(sorted(before - after))
        )
        await self._emit(changed, actor_id=actor_id or self._host.id)

    def _require_plugins(self) -> PluginHost:
        if self._plugins is None:
            raise Conflict("plugins are not available on this host")
        return self._plugins

    async def _load_plugins(
        self, plugins: PluginHost, *, actor_id: str | None = None, force: bool = False
    ) -> None:
        await asyncio.to_thread(plugins.load)
        plugins.connect_servers()
        await self._sync_plugins(actor_id=actor_id, force=force)
        if plugins.hooks("session_start"):
            self._background(plugins.session_started(self._publisher.room))

    async def _sync_plugins(self, *, actor_id: str | None = None, force: bool = False) -> None:
        if self._plugins is None:
            return
        plugins, commands = self._plugins.views(), self._plugins.command_views()
        if force or (plugins, commands) != (self._state.plugins, self._state.commands):
            changed = PluginsChanged(plugins=plugins, commands=commands)
            await self._emit(changed, actor_id=actor_id or self._host.id)

    async def _run_command(self, participant: Participant, command: CommandRun) -> None:
        found = self._require_plugins().get(command.name)
        if found is None:
            raise NotFound(f"no command /{command.name}")
        if found.view.host_only and participant.role is not Role.HOST:
            raise Forbidden(f"/{command.name} is for the host")
        invoked = CommandInvoked(command=command.name, args=command.args, invoker_id=participant.id)
        await self._emit(invoked, actor_id=participant.id)
        context = CommandContext(
            command=command.name,
            args=command.args,
            author=participant.name,
            author_id=participant.id,
            role=participant.role,
            workspace=self._require_plugins().workspace,
            inbox=self._inbox,
            asker=partial(self._plugin_ask, direct(participant.id, participant.role)),
            switcher=self._require_plugins().switch_model,
            sessions=_PluginSessions(self, participant.id),
        )
        self._background(self._invoke_plugin(found, context))

    async def _invoke_plugin(self, found: PluginCommand, context: CommandContext) -> None:
        try:
            await found.handler(context)
        except Exception as error:
            log.exception("actor.plugin_command_failed", command=context.command)
            text = f"/{context.command} failed: {type(error).__name__}: {error}"
            self._inbox.put(PluginReply(context.command, context.author_id, text, ok=False))

    def _open_question(self, question: PluginQuestion) -> None:
        if not self._publisher.is_online(question.invoker_id):
            question.answer.set_result(None)
            return
        if question.invoker_id in self._question_of:
            question.answer.set_exception(
                PluginError("the person already has a question from a plugin open")
            )
            return
        ask_id = self._ids.new("pq_")
        self._questions[ask_id] = question
        self._question_of[question.invoker_id] = ask_id
        asked = PluginAsked(
            ask_id=ask_id,
            command=question.command,
            kind=AskKind(question.kind),
            title=question.title.strip()[:300] or f"/{question.command}",
            options=question.options,
            default=question.default[:4000],
        )
        self._publisher.deliver_to(question.invoker_id, self._redactor.scrub(asked))
        asyncio.get_running_loop().call_later(
            QUESTION_TIMEOUT_S, self._close_question, ask_id, None
        )

    def _close_question(self, ask_id: str, value: str | None) -> None:
        question = self._questions.pop(ask_id, None)
        if question is None:
            return
        self._question_of.pop(question.invoker_id, None)
        if not question.answer.done():
            question.answer.set_result(value)

    async def _plugin_line(self, plugin: str, text: str) -> None:
        line = " ".join(text.split())[:MAX_LINE_CHARS]
        if plugin in self._lines_waiting:
            self._lines_waiting[plugin] = line
            return
        now = asyncio.get_running_loop().time()
        wait = self._lines_at.get(plugin, -LINE_INTERVAL_S) + LINE_INTERVAL_S - now
        if wait > 0:
            self._lines_waiting[plugin] = line
            asyncio.get_running_loop().call_later(wait, self._inbox.put, PluginLineFlush(plugin))
            return
        lines = self._state.plugin_lines
        current = next((each.text for each in lines if each.plugin == plugin), "")
        loaded = self._plugins is not None and any(
            view.name == plugin and view.status is PluginStatus.LOADED
            for view in self._plugins.views()
        )
        if line == current or not loaded:
            return
        self._lines_at[plugin] = now
        await self._emit(PluginLineSet(plugin=plugin, text=line), actor_id=self._host.id)

    async def _plugin_ask(
        self, provenance: Provenance, question: str, history: bool, main: bool
    ) -> str:
        try:
            answer = await self._agent.ask(
                question, history=history, main=main, provenance=provenance
            )
        except AskFailed as error:
            raise PluginError(f"the model could not answer: {error}") from None
        return self._redactor.redact(answer)

    async def _plugin_prompt(self, request: PluginPrompt) -> None:
        author = self._state.participants.get(request.invoker_id)
        text = request.text.strip()[:MAX_PROMPT_CHARS]
        problem = (
            "the participant who ran it has left the room"
            if author is None or author.role is Role.VIEWER
            else "the prompt is empty"
            if not text
            else HANDING_OVER
            if self._desk is not None and self._desk.frozen
            else None
        )
        if author is not None and problem is None:
            delivery = Delivery.FOLLOW_UP if request.follow_up else Delivery.NOW
            display = (request.display or "").strip()[:MAX_DISPLAY_CHARS] or None
            try:
                await self._submit(
                    author,
                    PromptSubmit(text=text, delivery=delivery),
                    via=request.command,
                    display=display,
                    from_hook=request.from_hook,
                )
            except DomainError as error:
                problem = str(error)
            else:
                return
        replied = CommandReplied(
            command=request.command,
            invoker_id=request.invoker_id,
            text=f"/{request.command} could not prompt the agent: {problem}",
            ok=False,
        )
        await self._emit(replied, actor_id=request.invoker_id)

    async def _inbox_start(self, command: InboxStart) -> None:
        """A colleague's item the host chose to start. It is a guest's prompt, never the host's:
        the sender is its initiator, so no rule that allows a tool by itself applies to the run.

        A draft only reads, and so it is never mixed into a run that is going: it would make that
        run read-only too. It may be asked again, and does not use up the item's real start."""
        draft = command.mode is InboxStartMode.DRAFT
        if draft:
            if self._state.run is not None:
                raise Conflict("a draft needs a session that is not running")
        elif command.item_id in self._inbox_started:
            raise Conflict("that inbox item was already started here")
        else:
            self._inbox_started.add(command.item_id)
        sender = Participant(
            id=f"p_inbox_{command.from_account}", name=command.from_name, role=Role.VIEWER
        )
        # Never connected, but known: the transcript, the queue and a resumed session name them.
        if sender.id not in self._state.participants:
            await self._emit(ParticipantJoined(participant=sender), actor_id=sender.id)
        await self._accept(
            sender,
            text=item_text(command.text, command.attachments),
            delivery=command.delivery,
            attachments=(),
            provenance=from_inbox(
                sender.id, sender.role, read_only=draft, handoff=command.kind is InboxKind.HANDOFF
            ),
            client_request_id=command.client_request_id,
        )

    async def _task_start(self, participant: Participant, command: TaskStart) -> None:
        """A team's task becomes the host's own first prompt: they read it and took it. Nothing
        else is adopted with it, which a room with a past would do."""
        if self._state.transcript or self._state.run is not None:
            raise Conflict("a task starts in a session of its own")
        proposals.ensure_attachments(self._state, command.attachments)
        if command.mode is not self._state.permission_mode:
            await self._set_permission_mode(command.mode, actor_id=participant.id)
        task = command.task
        await self._accept(
            participant,
            text=f"Task t{task.number}: {task.title}\n\n{command.text}".rstrip(),
            delivery=Delivery.NOW,
            attachments=command.attachments,
            provenance=direct(participant.id, participant.role),
            client_request_id=command.client_request_id,
            task=task,
        )

    async def _decide(self, participant: Participant, command: ProposalDecide) -> None:
        proposal = self._state.proposals.get(command.proposal_id)
        decided = proposals.decide(self._state, decided_by=participant.id, command=command)
        await self._emit(decided, actor_id=participant.id)
        if proposal is None or not isinstance(decided, ProposalApproved):
            return
        author = self._state.participants.get(proposal.author_id) or Participant(
            id=proposal.author_id, name="former participant", role=Role.VIEWER
        )
        await self._accept(
            author,
            text=decided.text,
            delivery=proposal.delivery,
            attachments=proposal.attachments,
            provenance=from_proposal(author.id, author.role),
            client_request_id=proposal.client_request_id,
        )

    async def _accept(
        self,
        author: Participant,
        *,
        text: str,
        delivery: Delivery,
        attachments: tuple[str, ...],
        provenance: Provenance,
        via: str | None = None,
        display: str | None = None,
        from_hook: bool = False,
        client_request_id: str | None = None,
        task: TaskOrigin | None = None,
    ) -> None:
        prompt_id = self._ids.new("pm_")
        if from_hook:
            self._hook_prompts.add(prompt_id)
        accepted = PromptAccepted(
            prompt_id=prompt_id,
            author_id=author.id,
            text=text,
            delivery=delivery,
            provenance=provenance,
            attachments=attachments,
            via=via,
            display=display,
            client_request_id=client_request_id,
            task=task,
        )
        await self._emit(accepted, actor_id=author.id)
        # The scripted agent has no words for a name.
        if self._namer is not None and self._agent_label not in ("", DEMO_AGENT):
            self._background(self._namer.prompted())
        if via != JOB:
            self._job_wakes = JOBS_IN_A_ROW
        await self._set_typing(author.id, typing=False)
        body, images, unread = await self._with_attachments(
            text, attachments, documents=self._agent.sees_documents
        )
        model = self._agent_label or "this session's model"
        if unread:
            # As for pictures below: the model gets a note, and the room is told why.
            self._publisher.publish_transient(
                ErrorRaised(
                    code=ErrorCode.INVALID,
                    message=f"{model} can't read PDFs: it was told only that "
                    f"{unread} PDF(s) were attached. Claude models read them.",
                ),
                actor_id=self._host.id,
            )
        if images and (problem := self._unseen(images)) is not None:
            # The model gets only a note that a picture was attached; the room is told why.
            self._publisher.publish_transient(
                ErrorRaised(
                    code=ErrorCode.INVALID,
                    message=f"{model} {problem}: it was told only that "
                    f"{len(images)} image(s) were attached",
                ),
                actor_id=self._host.id,
            )
        if self._state.permission_mode is PermissionMode.PLAN:
            body = f"{body}\n\n{PLAN_NOTE}"
        turn = self._with_unheard(
            UserTurn(
                id=prompt_id,
                author=Actor(id=author.id, kind=ActorKind.HUMAN, name=author.name),
                provenance=provenance,
                text=body,
                images=images,
                unasked=via == JOB,
                shown=display or text,
            )
        )
        if self._state.run is None:
            await self._start_run(turn)
        elif delivery is Delivery.FOLLOW_UP:
            self._agent.follow_up(turn)
        else:
            self._agent.steer(turn)

    async def _restore_files(self, before: str, *, actor_id: str) -> None:
        if self._undo is None:
            raise Conflict("this host keeps no earlier versions of files")
        if self._state.run is not None or self._state.queue:
            raise Conflict("stop the agent first: it may be changing these files now")
        prompts = given(await self._store.read())
        if before not in prompts:
            raise NotFound(f"no prompt {before} in this session")
        undone = await self._undo.back_before(set(prompts[prompts.index(before) :]), before)
        if not undone.restored and not undone.left:
            raise Conflict("nothing to put back: no earlier versions of files are kept since then")
        event = FilesRestored(
            before_prompt_id=before,
            restored=undone.restored,
            left=undone.left,
        )
        if event.restored:
            self._agent.tell(restored_note(event))
        await self._emit(event, actor_id=actor_id)

    async def fork(
        self,
        *,
        title: str | None,
        before_prompt_id: str | None,
        actor_id: str,
        switch: bool = False,
    ) -> SessionForked:
        """Copy this session into a new one and tell the room. Returns what it announced."""
        if self._data_dir is None:
            raise Conflict("this host cannot fork its session")
        before_seq: int | None = None
        if before_prompt_id is not None:
            records = await self._store.read()
            before_seq = next(
                (
                    record.seq
                    for record in records
                    if isinstance(record.event, PromptAccepted)
                    and record.event.prompt_id == before_prompt_id
                ),
                None,
            )
            if before_seq is None:
                raise NotFound(f"no prompt {before_prompt_id} in this session")
        room = self._ids.new("r_")
        name = (title or "").strip() or None
        try:
            await asyncio.to_thread(
                fork_session,
                self._data_dir,
                self._publisher.room,
                room,
                before_seq=before_seq,
                before_prompt_id=before_prompt_id,
                title=name,
                now=self._clock.now(),
            )
        except (ValueError, sqlite3.Error) as error:
            raise Conflict(f"could not fork the session: {error}") from None
        info = await asyncio.to_thread(read_session, session_path(self._data_dir, room))
        forked = SessionForked(
            room=room,
            title=info.title if info is not None else (name or room),
            before_prompt_id=before_prompt_id,
            switch=switch,
        )
        await self._emit(forked, actor_id=actor_id)
        return forked

    async def open_session(self, room: str, *, actor_id: str) -> SessionSwitch:
        """Ask the host's client to switch to another session this host keeps."""
        if self._data_dir is None:
            raise Conflict("this host cannot switch sessions")
        try:
            info = await asyncio.to_thread(read_session, session_path(self._data_dir, room))
        except ValueError:
            info = None
        if info is None:
            raise NotFound(f"no session {room}")
        switch = SessionSwitch(room=room, title=info.title)
        await self._emit(switch, actor_id=actor_id)
        return switch

    def _with_unheard(self, turn: UserTurn) -> UserTurn:
        """The prompt carrying the room's chat since the agent's last turn, read just before it.

        A guest's words in that chat make it a guest's prompt.
        """
        if not self._unheard:
            return turn
        provenance = turn.provenance
        for author, _ in self._unheard:
            provenance = merge(provenance, direct(author.id, author.role))
        chat = chat_lines((author.name, text) for author, text in self._unheard)
        self._unheard.clear()
        return turn.model_copy(update={"provenance": provenance, "chat": chat})

    async def _start_run(self, turn: UserTurn) -> None:
        run_id = self._ids.new("run_")
        if all(step.state is StepState.DONE for step in self._state.steps):
            # A list that is done says nothing of the next piece of work.
            await self._show_steps(())
        if self._plugins is not None and self._plugins.hooks("run_end"):
            self._run_changes = ChangeLedger(self._plugins.workspace)
        await self._emit(RunStarted(run_id=run_id, prompt_id=turn.id, provenance=turn.provenance))
        lender = self._lender_for(turn)
        if lender is not None and self._people is not None:
            # The guest's own agent answers: the host's model is not used for this prompt.
            people, call_id, text = self._people, self._ids.new("tc_"), turn.text
            self._agent.relay(
                run_id, lambda cancel: lent_run(people, lender, text, call_id, cancel)
            )
            return
        plugins = self._plugins
        if plugins is None or not (plugins.hooks("before_run") or plugins.hooks("input")):
            self._agent.start(run_id, turn)
            return

        async def prepare(prompt: UserTurn) -> tuple[UserTurn, list[tuple[str, str]]]:
            info = PromptInfo(
                prompt_id=prompt.id,
                text=prompt.text,
                author_id=prompt.provenance.initiator_id,
                role=prompt.provenance.initiator_role.value,
            )
            text = await plugins.rewrite_input(info)
            if text != prompt.text:
                prompt = prompt.model_copy(update={"text": text})
                info = replace(info, text=text)
            added = await plugins.before_run(info)
            return prompt, [(name, self._redactor.redact(note)) for name, note in added]

        self._agent.start(run_id, turn, prepare)

    async def _on_agent(self, run_id: str, event: agent.AgentEvent) -> None:
        if self._state.run is None or self._state.run.id != run_id:
            return
        if not isinstance(event, agent.MessageDelta):
            await self._record_spans()
        match event:
            case agent.MessageStart(message_id=message_id):
                self._streaming[message_id] = ""
                await self._emit(MessageStarted(run_id=run_id, message_id=message_id))
            case agent.MessageDelta(message_id=message_id, text=text, thinking=thinking):
                safe = self._streams.feed(f"{message_id}:{thinking}", text)
                await self._delta(message_id, safe, thinking=thinking)
            case agent.MessageEnd(message_id=message_id, text=text, thinking=thinking):
                for kind in (True, False):
                    held = self._streams.close(f"{message_id}:{kind}")
                    await self._delta(message_id, held, thinking=kind)
                if run_id in self._peer_runs and text.strip():
                    self._peer_text[run_id] = text.strip()
                self._streaming.pop(message_id, None)
                await self._emit(
                    MessageEnded(run_id=run_id, message_id=message_id, text=text, thinking=thinking)
                )
            case agent.ToolsLoaded(names=names):
                await self._emit(ToolsLoaded(tools=names))
            case agent.ContextNote(plugin=plugin, text=text):
                await self._emit(PluginContextAdded(run_id=run_id, plugin=plugin, text=text))
            case agent.Delivered(prompt_ids=prompt_ids):
                for prompt_id in prompt_ids:
                    await self._emit(
                        PromptDequeued(prompt_id=prompt_id, reason=DequeueReason.DELIVERED)
                    )
            case agent.Compacting(tokens_before=tokens_before):
                await self._emit(ContextCompacting(run_id=run_id, tokens_before=tokens_before))
            case agent.ContextFill() as fill:
                await self._sync_context(fill)
            case agent.Compacted(summary=summary, tokens_before=tokens_before, kept_from=kept):
                await self._emit(
                    ContextCompacted(
                        run_id=run_id, summary=summary, tokens_before=tokens_before, kept_from=kept
                    )
                )
            case agent.ToolStart(call=call):
                await self._emit(ToolStarted(run_id=run_id, call=call))
            case agent.ToolOutput(call_id=call_id, chunk=chunk):
                if safe := self._streams.feed(call_id, chunk):
                    await self._emit(ToolOutput(call_id=call_id, chunk=safe))
            case agent.ToolEnd(call_id=call_id, result=result):
                if held := self._streams.close(call_id):
                    await self._emit(ToolOutput(call_id=call_id, chunk=held))
                await self._emit(
                    ToolEnded(
                        run_id=run_id,
                        call_id=call_id,
                        ok=not result.is_error,
                        output=result.content,
                        diff=result.diff,
                    )
                )
            case agent.RunEnd(reason=reason, usage=usage, error=error):
                await self._finish_run(run_id, reason, usage, error)

    async def _delta(self, message_id: str, text: str, *, thinking: bool) -> None:
        """Part of a reply, already masked: also what someone who joins mid-reply is given."""
        if not text:
            return
        if not thinking:
            self._streaming[message_id] = self._streaming.get(message_id, "") + text
        await self._emit(MessageDelta(message_id=message_id, text=text, thinking=thinking))

    async def _finish_run(
        self, run_id: str, reason: RunEndReason, usage: Usage, error: str | None
    ) -> None:
        await self._close_people("the run ended", DelegationOutcome.CANCELLED)
        asked = self._peer_runs.pop(run_id, None)
        answer = self._peer_text.pop(run_id, "")
        if asked is not None and self._hub_asked.pop(asked.id, None) is not None:
            if self._hub_answers is not None:
                said = answer or f"the session could not answer: {error or reason}"
                self._background(self._hub_answers.answer(asked.id, said))
            asked = None
        if asked is not None:
            failed = reason is not RunEndReason.STOP or not answer
            await self._emit(
                PeerAnswered(
                    request_id=asked.id,
                    to=asked.participant_id,
                    text=answer,
                    error=(error or f"the run ended: {reason}") if failed and not answer else None,
                )
            )
        for resolved in approvals.abandon_all(self._state):
            self._cancel_timer(resolved.approval_id)
            self._registry.resolve(resolved.approval_id, ApprovalDecision.REJECT)
            await self._emit(resolved)
        self._streaming.clear()
        self._streams.clear()
        await self._record_spans()
        await self._record_usage()
        run = self._state.run
        await self._emit(RunEnded(run_id=run_id, reason=reason, usage=usage, error=error))
        self._plan_idle_compaction(after=run_id)
        changes, self._run_changes = self._run_changes, None
        if run is not None and self._plugins is not None and changes is not None:
            if run.prompt_id in self._hook_prompts:
                self._hook_prompts.discard(run.prompt_id)
            else:
                info = RunInfo(
                    run_id=run_id,
                    reason=reason.value,
                    error=error,
                    author_id=run.provenance.initiator_id,
                    role=run.provenance.initiator_role.value,
                    files=tuple(path for path, _, _ in changes.files()),
                    input_tokens=usage.prompt_tokens,
                    output_tokens=usage.output_tokens,
                )
                self._background(self._plugins.run_ended(info))
        pending = self._agent.drain_pending()
        if reason is RunEndReason.ABORTED:
            for turn in pending:
                await self._emit(PromptDequeued(prompt_id=turn.id, reason=DequeueReason.DROPPED))
            # Stopped by a person: what it left running does not start it again, also when a
            # command ends only later.
            self._job_wakes = 0
            if self._shells is not None:
                self._shells.take_ended()
            return
        if not pending:
            await self._shells_ended()
            return
        first, *rest = pending
        await self._emit(PromptDequeued(prompt_id=first.id, reason=DequeueReason.DELIVERED))
        await self._start_run(first)
        for turn in rest:
            self._agent.follow_up(turn)

    async def _on_disconnect(self, connection: Connection) -> None:
        self._arrivals.pop(connection.id, None)
        self._devices.pop(connection.id, None)
        for waiting in self._pairing.values():
            waiting.pop(connection.id, None)
        knock = self._knocking.pop(connection.id, None)
        if knock is not None:
            knock.timer.cancel()
            if knock.request_id in self._state.join_requests:
                await self._emit(
                    joins.resolve(self._state, knock.request_id, JoinDecision.GONE, None)
                )
            return
        participant_id = self._publisher.unbind(connection)
        if participant_id is None:
            return
        if self._publisher.is_online(participant_id):
            await self._sync_sealed(participant_id)
            return
        # Typing belongs to the connection that dropped; only the seat waits out the grace.
        await self._set_typing(participant_id, typing=False)
        participant = self._state.participants.get(participant_id)
        if (
            participant is None
            or not participant.connected
            or participant_id in self._disconnecting
        ):
            return
        self._disconnecting[participant_id] = asyncio.get_running_loop().call_later(
            self._disconnect_grace_s,
            self._inbox.put,
            DisconnectExpired(participant_id),
        )

    async def _sync_sealed(self, participant_id: str, *, joining: Connection | None = None) -> None:
        """Says so when a device of someone who is here changes whether all of theirs are sealed.
        Said before the device is told the room, so nobody in it looks sealed when they are not."""
        person = self._state.participants.get(participant_id)
        open_now = self._publisher.connections_of(participant_id)
        if joining is not None:
            open_now.append(joining)
        sealed = all(connection.sealed for connection in open_now)
        if person is not None and person.connected and person.sealed != sealed:
            await self._emit(
                ParticipantSealed(participant_id=participant_id, sealed=sealed),
                actor_id=participant_id,
            )

    def _cancel_disconnect(self, participant_id: str) -> None:
        timer = self._disconnecting.pop(participant_id, None)
        if timer is not None:
            timer.cancel()

    async def _finish_disconnect(self, participant_id: str) -> None:
        self._cancel_disconnect(participant_id)
        participant = self._state.participants.get(participant_id)
        if (
            self._publisher.is_online(participant_id)
            or participant is None
            or not participant.connected
        ):
            return
        await self._set_typing(participant_id, typing=False)
        for delegation in list(self._state.delegations.values()):
            if delegation.to == participant_id:
                await self._end_task(
                    delegation.id, DelegationOutcome.FAILED, "they left the session"
                )
        if participant_id in self._question_of:
            self._close_question(self._question_of[participant_id], None)
        await self._set_selection(participant_id, SelectionSet(selection=None))
        await self._set_cursor(participant_id, CursorSet(cursor=None))
        if participant_id in self._state.participants:
            await self._emit(
                ParticipantLeft(participant_id=participant_id), actor_id=participant_id
            )

    def lend_through(self, people: "InboxPeople") -> None:
        """Where a guest's prompt goes when guests use their own agents."""
        self._people = people

    def _lender_for(self, turn: UserTurn) -> Helper | None:
        if self._state.guest_agent is not GuestAgent.OWN:
            return None
        guest = turn.provenance.initiator_id
        if turn.provenance.initiator_role is Role.HOST or guest not in self._state.helpers:
            return None
        person = self._state.participants.get(guest)
        if person is None or not self._publisher.is_online(guest):
            return None
        return Helper(guest, person.name, self._state.helpers[guest].agent)

    async def _peer_ask(self, participant: Participant, text: str, from_repo: str | None) -> None:
        if account_of(participant.id) is None:
            raise Forbidden("only another session of the organization asks this session's agent")
        if self._state.briefing_sharing is BriefingSharing.OFF:
            raise Conflict("this session does not take asks from the organization")
        if any(ask.participant_id == participant.id for ask in self._state.peer_requests.values()):
            raise Conflict("your session already asked, wait for the answer")
        request = PeerRequestView(
            id=self._ids.new("pa_"),
            participant_id=participant.id,
            name=participant.name,
            from_repo=" ".join((from_repo or "").split()) or None,
            text=text,
            asked_at=self._clock.now(),
        )
        await self._emit(PeerAsked(request=request), actor_id=participant.id)
        # In danger mode another session's prompt would run with no approval: the host lets it in.
        if (
            self._state.briefing_sharing is BriefingSharing.ORGANIZATION
            and self._state.permission_mode is not PermissionMode.DANGER
        ):
            await self._emit(
                PeerResolved(request_id=request.id, participant_id=participant.id, granted=True)
            )
            await self._run_peer(request)

    def answer_hub_through(self, questions: RoomQuestions) -> None:
        self._hub_answers = questions

    async def _hub_question_gone(self, question_id: str) -> None:
        """Plural stopped waiting for a question no one let in yet: take the ask down."""
        if self._hub_asked.pop(question_id, None) is None:
            return
        if question_id in self._state.peer_requests:
            await self._emit(
                PeerResolved(request_id=question_id, participant_id=PLURAL_PEER, granted=False)
            )

    async def _hub_question(self, question: RoomQuestion) -> None:
        """Plural asks for someone in the chat. It goes the way another session's ask goes: the
        host lets it in, unless the room is open and takes the team's asks."""
        if self._hub_answers is None:
            return
        if self._state.briefing_sharing is BriefingSharing.OFF:
            await self._hub_answers.answer(question.id, "", declined=True)
            return
        if question.id in self._state.peer_requests or question.id in self._hub_asked:
            return
        self._hub_asked[question.id] = question
        request = PeerRequestView(
            id=question.id,
            participant_id=PLURAL_PEER,
            name=f"Plural · {question.asked_by_name}",
            text=question.text,
            asked_at=self._clock.now(),
        )
        await self._emit(PeerAsked(request=request))
        # Let in without asking only an open room that takes the team's asks; the prompt then runs
        # as a guest's, so what it writes or runs still waits for the owner. Danger mode lifts
        # that, so there the owner always decides.
        if (
            question.open
            and self._state.briefing_sharing is BriefingSharing.ORGANIZATION
            and self._state.permission_mode is not PermissionMode.DANGER
        ):
            await self._emit(
                PeerResolved(request_id=request.id, participant_id=PLURAL_PEER, granted=True)
            )
            await self._run_peer(request)

    async def _run_peer(self, request: PeerRequestView) -> None:
        question = self._hub_asked.get(request.id)
        if question is not None:
            # Whoever asked Plural is a guest here, whether or not they are in the room: their
            # words never run with the host's trust, and connectors answer as them.
            asker = Participant(
                id=hub_participant_id(question.asked_by), name=request.name, role=Role.VIEWER
            )
            if asker.id not in self._state.participants:
                # Known to the room by name, so its prompt and approvals say who it came from;
                # never connected, so never a seat.
                await self._emit(ParticipantJoined(participant=asker))
            await self._accept(
                asker,
                text=(
                    f"{request.name.removeprefix('Plural · ')} asked Plural in the team's chat, "
                    "and Plural asks you. Answer from this session and repository; only your "
                    "last message goes back to the chat, so make it complete and short.\n\n"
                    + request.text
                ),
                delivery=Delivery.FOLLOW_UP,
                attachments=(),
                provenance=direct(asker.id, asker.role),
                via="session",
                display=f"{request.name}: {request.text}",
            )
            if self._state.run is not None:
                self._peer_runs[self._state.run.id] = request
            return
        asker = self._state.participants.get(request.participant_id)
        if asker is None:
            return
        where = f" (working on {request.from_repo})" if request.from_repo else ""
        body = (
            f"{request.name}'s session{where} asks you, from another session of the organization. "
            "Answer from this repository and what you know here; their agent reads only your "
            "last message, so make it complete.\n\n" + request.text
        )
        await self._accept(
            asker,
            text=body,
            delivery=Delivery.FOLLOW_UP,
            attachments=(),
            provenance=direct(asker.id, asker.role),
            via="session",
            display=request.text,
        )
        if self._state.run is not None:
            self._peer_runs[self._state.run.id] = request

    async def _ask_person(self, asked: QuestionNeeded) -> None:
        question = QuestionView(
            id=self._ids.new("q_"),
            asked_of=asked.asked_of,
            items=asked.items,
            asked_at=self._clock.now(),
            everyone=asked.everyone,
        )
        self._asking[question.id] = asked.reply
        await self._emit(QuestionAsked(question=self._redactor.scrub(question)))

    async def _hand_task(self, needed: DelegationNeeded) -> None:
        lender = self._state.helpers.get(needed.participant_id)
        if lender is None or not self._publisher.is_online(needed.participant_id):
            needed.reply.set_result(
                DelegationResult(DelegationOutcome.FAILED, None, "they no longer lend an agent")
            )
            return
        # Secrets the host knows never leave for someone else's computer.
        delegation = self._redactor.scrub(
            DelegationView(
                id=self._ids.new("dg_"),
                to=needed.participant_id,
                task=needed.task,
                kind=needed.kind,
                requested_at=self._clock.now(),
            )
        )
        self._tasks[delegation.id] = needed
        await self._emit(DelegationRequested(delegation=delegation))
        needed.emit("waiting for them to take it\n")

    async def _drop_waiting(self, reply: asyncio.Future[object], reason: str) -> None:
        for question_id, waiting in list(self._asking.items()):
            if waiting is reply:
                self._asking.pop(question_id, None)
                if question_id in self._state.questions:
                    await self._emit(QuestionAnswered(question_id=question_id, skipped=True))
        for delegation_id, task in list(self._tasks.items()):
            if task.reply is reply:
                await self._end_task(delegation_id, DelegationOutcome.CANCELLED, reason)

    async def _end_task(self, delegation_id: str, outcome: DelegationOutcome, error: str) -> None:
        delegation = self._state.delegations.get(delegation_id)
        task = self._tasks.pop(delegation_id, None)
        if delegation is not None:
            await self._emit(
                DelegationFinished(
                    delegation_id=delegation_id, to=delegation.to, outcome=outcome, error=error
                )
            )
        if task is not None and not task.reply.done():
            task.reply.set_result(DelegationResult(outcome, None, error))

    async def _close_people(self, reason: str, outcome: DelegationOutcome) -> None:
        for question_id in list(self._state.questions):
            waiting = self._asking.pop(question_id, None)
            if waiting is not None and not waiting.done():
                waiting.set_result(None)
            await self._emit(QuestionAnswered(question_id=question_id, skipped=True))
        for delegation_id in list(self._state.delegations):
            await self._end_task(delegation_id, outcome, reason)

    async def _shown(self, attachment_id: str, participant_id: str) -> bool:
        """Whether the room has seen this attachment: on the board, on a prompt or a proposal of
        this session, or it is the asker's own. Only then may they fetch it."""
        state = self._state
        meta = state.attachments.get(attachment_id)
        if meta is None:
            return False
        if meta.owner_id == participant_id:
            return True
        if any(stroke.image == attachment_id for stroke in state.board.strokes):
            return True
        if any(attachment_id in entry.attachments for entry in state.transcript):
            return True
        if any(attachment_id in proposal.attachments for proposal in state.proposals.values()):
            return True
        # A prompt older than the transcript keeps is still in the log.
        return any(
            isinstance(record.event, PromptAccepted) and attachment_id in record.event.attachments
            for record in await self._store.read()
        )

    async def _attach(self, participant: Participant, command: FileAttach) -> None:
        name = joins.shown_name(command.name) or "file"
        if is_denied_path(PurePath(name)):
            raise Invalid(f"{name} looks like a secret file, so it was not attached")
        if command.part >= command.parts:
            raise Invalid("part is past the last one")
        try:
            data = base64.b64decode(command.content_b64, validate=True)
        except binascii.Error as error:
            raise Invalid("content is not valid base64") from error
        if command.parts > 1:
            try:
                whole = self._uploads.add(
                    participant.id, command.sha256, command.part, command.parts, data
                )
            except UploadError as error:
                raise Invalid(str(error)) from error
            if whole is None:
                return
            data = whole
        match kind_of(data):
            case "image":
                limit = self._max_image_bytes
            case "document":
                limit = self._max_document_bytes
            case "text":
                limit = self._max_attachment_bytes
            case None:
                raise Invalid(f"{name} cannot be read by the agent: attach {SUPPORTED}")
        if len(data) > limit:
            raise Invalid(f"attachment exceeds {limit} bytes ({size_text(limit)})")
        if hashlib.sha256(data).hexdigest() != command.sha256:
            raise Invalid("sha256 mismatch")
        attachment_id = self._ids.new("at_")
        await self._vault.save(attachment_id, data)
        meta = AttachmentMeta(
            id=attachment_id,
            name=name,
            size=len(data),
            sha256=command.sha256,
            owner_id=participant.id,
        )
        await self._emit(AttachmentAdded(attachment=meta), actor_id=participant.id)

    async def _history(self, records: Sequence[EventRecord]) -> list[Message]:
        names = {pid: participant.name for pid, participant in self._state.participants.items()}
        texts: dict[str, str] = {}
        for record in records:
            event = record.event
            if isinstance(event, PromptAccepted) and event.attachments:
                try:
                    texts[event.prompt_id], _, _ = await self._with_attachments(
                        event.text, event.attachments, images=False
                    )
                except (KeyError, OSError):
                    log.warning("actor.attachment_missing", prompt_id=event.prompt_id)
        return history.replay(records, names=names, texts=texts)

    def _unseen(self, images: tuple[LlmImage, ...]) -> str | None:
        """Why the model will not see these pictures, if it will not."""
        images = tuple(image for image in images if not image.document)
        if not images:
            return None
        if not self._agent.sees_images:
            return "can't see pictures"
        limit = self._agent.image_limit
        if limit is not None and sum(len(image.data) for image in images) > limit:
            return "can't take pictures this large"
        return None

    async def _with_attachments(
        self,
        text: str,
        attachment_ids: tuple[str, ...],
        *,
        images: bool = True,
        documents: bool = True,
    ) -> tuple[str, tuple[LlmImage, ...], int]:
        """The prompt with its text attachments inlined, its images and PDFs apart, and how many
        PDFs were left out because the model cannot read them (`documents` False).

        A replayed history keeps only a note of each image and PDF, so a restart does not resend
        them. A long text attachment is cut short, with a note saying so.
        """
        parts = [text]
        media: list[LlmImage] = []
        unread = 0
        for attachment_id in attachment_ids:
            meta = self._state.attachments[attachment_id]
            data = await self._vault.read(attachment_id)
            media_type = image_type(data) or document_type(data)
            what = "image" if image_type(data) else "PDF"
            if media_type is None:
                body = as_text(data, self._max_inline_text_bytes)
                parts.append(f"[attachment {meta.name}, untrusted]\n{body}")
            elif not images:
                parts.append(f"[{what} {meta.name}, no longer available]")
            elif what == "PDF" and not documents:
                unread += 1
                parts.append(f"[PDF {meta.name}, attached, but this model cannot read PDFs]")
            else:
                parts.append(f"[{what} {meta.name}, untrusted, attached]")
                media.append(LlmImage(media_type=media_type, data=base64.b64encode(data).decode()))
        return "\n\n".join(parts), tuple(media), unread

    async def _grant_briefing(self, ask: BriefingRequestView, *, decided_by: str | None) -> None:
        await self._emit(
            briefings.decide(self._state, ask.id, True, decided_by), actor_id=decided_by
        )
        self._start_briefing(ask)

    def _start_briefing(self, ask: BriefingRequestView) -> None:
        self._briefing_at[joins.asks_as(self._state, ask.participant_id)] = self._clock.now()
        self._background(self._write_briefing(ask, self._state.last_seq))

    async def _write_briefing(self, ask: BriefingRequestView, as_of: int) -> None:
        if self._briefing is None:
            self._inbox.put(BriefingReady(ask, "", as_of, "this host cannot write briefings"))
            return
        try:
            asker = self._state.participants.get(ask.participant_id)
            # Gone since asking: no one the team's pages may reach unasked.
            role = asker.role if asker is not None else Role.VIEWER
            written = await self._briefing.write(
                direct(ask.participant_id, role),
                ask.focus,
                ask.update,
                as_of=as_of,
                when=self._clock.now(),
                cancel=asyncio.Event(),
            )
        except BriefingFailed as error:
            self._inbox.put(BriefingReady(ask, "", as_of, f"the model could not write it: {error}"))
        except Exception:
            log.exception("actor.briefing_failed")
            self._inbox.put(BriefingReady(ask, "", as_of, "could not write the briefing"))
        else:
            self._inbox.put(BriefingReady(ask, written, as_of))

    async def _import_briefing(self, host: Participant, command: BriefingImport) -> None:
        if self._desk is not None and self._desk.packed:
            raise Conflict(HANDING_OVER)
        if any(
            item.source == command.source and item.as_of_seq == command.as_of_seq
            for item in self._state.briefings_imported
        ):
            raise Conflict("your agent already has this briefing")
        text = self._redactor.redact(command.text)
        self._agent.add_notes(NotesTurn(source=command.source, text=text))
        item = BriefingImportView(
            id=self._ids.new("bi_"),
            source=command.source,
            as_of_seq=command.as_of_seq,
            chars=len(text),
            at=self._clock.now(),
        )
        await self._emit(BriefingImported(item=item, text=text), actor_id=host.id)

    async def _ban(self, participant_id: str) -> None:
        """Whoever came by proving who they are is also refused for the rest of the session."""
        account = account_of(participant_id)
        if account is not None and self._hub is not None:
            self._hub.ban(account)
            await self._store.set_meta("hub_banned", json.dumps(self._hub.banned))

    def _only_watches(self, participant_id: str) -> bool:
        person = self._state.participants.get(participant_id)
        return person is None or person.role is Role.VIEWER

    def _writes(self, participant_id: str) -> bool:
        account = account_of(participant_id)
        return account is not None and self._hub is not None and self._hub.writes(account)

    def _remember_writer(self, participant_id: str, *, writes: bool) -> None:
        """A host's say on who writes holds in its rooms of this channel, for hub people."""
        account = account_of(participant_id)
        if account is not None and self._hub is not None:
            self._hub.let_write(account, writes)

    def _require_guest(self, participant_id: str) -> None:
        target = self._state.participants.get(participant_id)
        if target is None:
            raise NotFound(f"participant {participant_id}")
        if target.role is Role.HOST:
            raise Conflict("host role cannot be changed")

    def _plan_idle_compaction(self, *, after: str) -> None:
        """Summarize a big conversation shortly before its prompt cache lapses, as Claude Code
        does: then the summary reads the conversation from the cache, and whoever comes back
        starts from the summary instead of writing the whole conversation to the cache again.
        Only on a cache that lasts long enough that a short pause in the work does not set it off.
        """
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None
        idle_run, self._idle_run = self._idle_run, None
        ttl = self._agent.cache_ttl_s
        if idle_run == after or not self._idle_compact_at or ttl is None or ttl < IDLE_MIN_TTL_S:
            return
        if self._agent.fill().tokens < self._idle_compact_at:
            return
        self._idle_timer = asyncio.get_running_loop().call_later(
            ttl * IDLE_SHARE_OF_TTL, self._inbox.put, IdleCompactionDue()
        )

    async def _compact_while_idle(self) -> None:
        self._idle_timer = None
        if self._state.run is not None or self._agent.active or not self._agent.can_compact:
            return
        tokens = self._agent.fill().tokens
        if tokens < self._idle_compact_at:
            return
        run_id = self._ids.new("run_")
        log.info("context.idle_compaction", tokens=tokens)
        provenance = direct(self._host.id, Role.HOST)
        await self._emit(
            RunStarted(run_id=run_id, prompt_id="", provenance=provenance), actor_id=self._host.id
        )
        self._idle_run = run_id
        self._agent.compact(run_id, reason="idle")

    def _cancel_timer(self, approval_id: str) -> None:
        timer = self._timers.pop(approval_id, None)
        if timer is not None:
            timer.cancel()

    async def _emit(self, event: Event, *, actor_id: str | None = None) -> None:
        event = self._redactor.scrub(event)
        if not event.durable:
            self._publisher.publish_transient(event, actor_id=actor_id)
            return
        record = await self._store.append(
            event, event_id=self._ids.new("e_"), ts=self._clock.now(), actor_id=actor_id
        )
        self._state = reduce(self._state, record)
        # Someone from the hub keeps no way to the host's computer once removed or made a viewer.
        match event:
            case (
                ParticipantRevoked(participant_id=shut_out)
                | ParticipantRoleChanged(participant_id=shut_out, role=Role.VIEWER)
            ) if account_of(shut_out) is not None:
                self._preview.revoke(shut_out)
            case _:
                pass
        if self._ledger is not None:
            self._ledger.observe(event)
        if self._run_changes is not None:
            self._run_changes.observe(event)
        if isinstance(
            event,
            PolicyRuleAdded
            | PolicyRuleRemoved
            | PermissionModeChanged
            | TrustedChanged
            | ParticipantLeft
            | ParticipantRoleChanged
            | ParticipantRevoked
            | HostHandedOver,
        ):
            self._sync_policy()
        self._publisher.publish(record)
        match event:
            case (
                ParticipantRevoked(participant_id=silenced)
                | ParticipantRoleChanged(participant_id=silenced, role=Role.VIEWER)
            ):
                await self._withdraw_prompts(silenced)
            case _:
                pass

    def _sync_policy(self) -> None:
        self._gate.use_session_rules(policies.to_rules(self._state.policy))
        self._gate.use_mode(self._state.permission_mode)
        self._gate.use_trusted(frozenset(self._state.trusted))


class _PluginSessions:
    """What a plugin command reaches of the sessions: forking this one and opening another."""

    def __init__(self, actor: SessionActor, actor_id: str) -> None:
        self._actor = actor
        self._actor_id = actor_id

    async def fork(self, title: str | None, before_prompt_id: str | None, switch: bool) -> str:
        forked = await self._actor.fork(
            title=title, before_prompt_id=before_prompt_id, actor_id=self._actor_id, switch=switch
        )
        return forked.room

    async def open(self, room: str) -> None:
        await self._actor.open_session(room, actor_id=self._actor_id)
