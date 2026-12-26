from datetime import datetime
from enum import StrEnum
from typing import Annotated, Final, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

from plural.protocol.preview import PREVIEW_URL_CHARS


class Model(BaseModel):
    model_config = ConfigDict(
        frozen=True, extra="ignore", json_schema_serialization_defaults_required=True
    )


class Role(StrEnum):
    HOST = "host"
    PARTICIPANT = "participant"
    VIEWER = "viewer"


class ActorKind(StrEnum):
    HUMAN = "human"
    AGENT = "agent"
    SYSTEM = "system"


class Origin(StrEnum):
    DIRECT = "direct"
    PROPOSAL = "proposal"
    # A colleague's item from the host's inbox that the host put to work (ADR 0026).
    INBOX = "inbox"


class PromptMode(StrEnum):
    OPEN = "open"
    REVIEW = "review"


class GuestAgent(StrEnum):
    """Whose AI answers a guest's prompt: the host's agent, or the agent the guest lends."""

    HOST = "host"
    OWN = "own"


class ChatMode(StrEnum):
    """Which messages the agent answers. mention: only those that tag @plrl, it reads the rest of
    the room's chat as context; all: every message, /team writes to people only."""

    MENTION = "mention"
    ALL = "all"


class PermissionMode(StrEnum):
    DEFAULT = "default"
    ACCEPT_EDITS = "accept_edits"
    # Edits go unasked, and so do commands, each in a box: no network, no change outside the
    # project. A command that has to leave the box asks.
    SANDBOX = "sandbox"
    PLAN = "plan"
    AUTO = "auto"
    # Like auto, and also for turns a guest started: the host is not asked for each edit or command.
    DANGER = "danger"


HOST_PARTICIPANT_ID: Final = "p_host"


class AdmissionMode(StrEnum):
    APPROVE = "approve"
    OPEN = "open"


class JoinDecision(StrEnum):
    ALLOW = "allow"
    VIEWER = "viewer"
    DENY = "deny"
    EXPIRED = "expired"
    GONE = "gone"
    REVOKED = "revoked"


class SkillScope(StrEnum):
    PROJECT = "project"
    GLOBAL = "global"


class McpStatus(StrEnum):
    CONNECTING = "connecting"
    READY = "ready"
    FAILED = "failed"
    OFF = "off"


class PluginStatus(StrEnum):
    LOADED = "loaded"
    FAILED = "failed"


class DequeueReason(StrEnum):
    DELIVERED = "delivered"
    CANCELLED = "cancelled"
    DROPPED = "dropped"


class Delivery(StrEnum):
    NOW = "now"
    STEER = "steer"
    FOLLOW_UP = "follow_up"


class ProposalDecision(StrEnum):
    APPROVE = "approve"
    REJECT = "reject"


class ApprovalDecision(StrEnum):
    ONCE = "once"
    ALWAYS = "always"
    REJECT = "reject"
    BLOCK = "block"
    # Answers to a folder request only: open the folder for reading, or for reading and writing.
    READ = "read"
    WRITE = "write"


class PolicyAction(StrEnum):
    ALLOW = "allow"
    ASK = "ask"
    DENY = "deny"


class ToolRisk(StrEnum):
    READ = "read"
    WRITE = "write"
    EXEC = "exec"


class RunEndReason(StrEnum):
    STOP = "stop"
    ABORTED = "aborted"
    ERROR = "error"
    LIMIT = "limit"


class EntryKind(StrEnum):
    PROMPT = "prompt"
    ASSISTANT = "assistant"
    TOOL = "tool"
    COMPACTION = "compaction"


class Actor(Model):
    id: str
    kind: ActorKind
    name: str


class Participant(Model):
    id: str
    name: str
    role: Role
    connected: bool = False
    # Every connection they have open is on the sealed channel (ADR 0037). One that is not opens
    # the room to the relay, whoever speaks: the host tells each person everything.
    sealed: bool = False


class Provenance(Model):
    initiator_id: str
    initiator_role: Role
    origin: Origin
    # A run that may only read: nothing it does may change or send anything, whatever the room's
    # mode and rules say. It stays on for everything that joins the run (ADR 0026).
    read_only: bool = False
    # The item asks to hand work over: a read-only draft writes a handoff note, not a reply.
    handoff: bool = False
    # Another guest's prompt joined the run: no one guest's trust covers it any more.
    mixed: bool = False


class TaskOrigin(Model):
    """The task of a team that a prompt came from (ADR 0057). Who took it is the prompt's author;
    this says whose words they are."""

    id: str = Field(min_length=1, max_length=64)
    number: int = Field(ge=1)
    title: str = Field(min_length=1, max_length=200)
    text_version: int = Field(ge=1)
    author_name: str = Field(min_length=1, max_length=80)
    written_by: Literal["person", "agent"] = "person"


class Usage(Model):
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0

    @property
    def prompt_tokens(self) -> int:
        return self.input_tokens + self.cache_read_tokens + self.cache_write_tokens

    def __add__(self, other: Self) -> Self:
        return self.model_copy(
            update={
                "input_tokens": self.input_tokens + other.input_tokens,
                "output_tokens": self.output_tokens + other.output_tokens,
                "cache_read_tokens": self.cache_read_tokens + other.cache_read_tokens,
                "cache_write_tokens": self.cache_write_tokens + other.cache_write_tokens,
            }
        )


class ToolCallView(Model):
    id: str
    name: str
    risk: ToolRisk
    subject: str = ""
    args: dict[str, JsonValue] = Field(default_factory=dict[str, JsonValue])
    # It changes a file that makes other programs run things (git hooks, CI, editor tasks):
    # only the host approves it, every time, and never for a guest's run.
    protected: bool = False


class AttachmentMeta(Model):
    id: str
    name: str
    size: int
    sha256: str
    owner_id: str


class ProposalView(Model):
    id: str
    author_id: str
    text: str
    delivery: Delivery
    attachments: tuple[str, ...] = ()
    client_request_id: str | None = None


class QueuedPrompt(Model):
    prompt_id: str
    author_id: str
    text: str
    delivery: Delivery


class HandoverEnd(StrEnum):
    DECLINED = "declined"
    CANCELLED = "cancelled"
    EXPIRED = "expired"


class HandoverView(Model):
    """The host has offered its seat to a participant, who has not finished taking it yet."""

    participant_id: str
    name: str
    accepted: bool = False


class FolderAccess(Model):
    """A request to reach a folder outside the workspace, put to the host before the call itself."""

    folder: str
    write: bool
    broad: bool = False


class ApprovalView(Model):
    id: str
    call: ToolCallView
    provenance: Provenance
    timeout_at: datetime
    suggested_patterns: tuple[str, ...] = ()
    warnings: tuple[str, ...] = ()
    folder: FolderAccess | None = None
    # It cannot be undone, so an approver the host named does not answer it (ADR 0018).
    host_only: bool = False


class PolicyRuleView(Model):
    id: str
    tool: str
    pattern: str
    action: PolicyAction


class SkillView(Model):
    name: str
    description: str
    scope: SkillScope
    builtin: bool = False
    hidden: bool = False
    # Turned on by the host for every session on its computer: its instructions are in the prompt.
    always: bool = False


class SkillHit(Model):
    package: str
    name: str
    installs: int = 0


class McpServerView(Model):
    name: str
    transport: str
    scope: SkillScope
    status: McpStatus
    tools: int = 0
    error: str | None = None
    # What a server of the workspace runs or reaches: the command and its arguments, or the url,
    # with the secrets in it masked. Never env or headers, and empty for the host's own servers.
    launch: str = ""
    # Names the exact configuration behind `launch`, which is masked and may be cut. `mcp.toggle`
    # sends it back, so the host enables what was shown. It holds until the host's next start.
    digest: str | None = None


class BackgroundView(Model):
    """A command, or a sub-agent, that the agent left running."""

    id: str
    command: str
    about: str = ""
    started_at: datetime
    # A sub-agent, whose task is `command`.
    agent: bool = False


MAX_STEPS: Final = 30
STEP_CHARS: Final = 200


class StepState(StrEnum):
    TODO = "todo"
    DOING = "doing"
    DONE = "done"


class StepView(Model):
    """One step of what the agent is going to do (ADR 0049)."""

    text: str = Field(
        min_length=1,
        max_length=STEP_CHARS,
        description="A few words on what is done, in the language of the conversation.",
    )
    state: StepState = StepState.TODO


class AgentView(Model):
    name: str
    description: str
    role: str
    tools: tuple[str, ...] = ()
    scope: SkillScope | None = None
    read_only: bool = True
    # A sub-agent the host turned off stays listed, but the agent cannot hand it tasks.
    enabled: bool = True


class UsageLine(Model):
    role: str
    model: str
    agent: str = ""
    uses: int = 0
    usage: Usage = Usage()


class PluginView(Model):
    name: str
    path: str
    status: PluginStatus
    commands: tuple[str, ...] = ()
    tools: tuple[str, ...] = ()
    error: str | None = None


class AskKind(StrEnum):
    CONFIRM = "confirm"
    SELECT = "select"
    INPUT = "input"


class PluginLine(Model):
    """A short status line a plugin keeps in the side panel, such as "tests ✓"."""

    plugin: str
    text: str


class PluginCommandView(Model):
    name: str
    plugin: str
    description: str
    usage: str = ""
    host_only: bool = False
    # A key that runs the command with no arguments in the terminal client: ctrl+<letter> or
    # f5 to f12.
    shortcut: str | None = None


class ContextPartKind(StrEnum):
    # The system prompt's sections.
    SYSTEM = "system"
    TOOL_RULES = "tool_rules"
    ENVIRONMENT = "environment"
    PROJECT_NOTES = "project_notes"
    SKILLS = "skills"
    AGENTS = "agents"
    PLUGINS = "plugins"
    # What the organization and the room's channel pinned (ADR 0027).
    ORG_CONTEXT = "team_context"
    # The declared tools' schemas.
    TOOLS = "tools"
    # The conversation.
    MESSAGES = "messages"
    TOOL_RESULTS = "tool_results"
    SUMMARY = "summary"
    NOTES = "notes"


class ContextPart(Model):
    kind: ContextPartKind
    tokens: int
    # The tool whose results these are.
    name: str | None = None


class SpanKind(StrEnum):
    RUN = "run"
    LLM = "llm"
    TOOL = "tool"
    APPROVAL = "approval"
    AGENT = "agent"


class SpanStatus(StrEnum):
    RUNNING = "running"
    OK = "ok"
    ERROR = "error"
    DENIED = "denied"
    CANCELLED = "cancelled"


class Span(Model):
    """One thing a run did: a model call, a tool call, a wait for approval, a sub-agent.

    Spans of a run form a tree through `parent_id`. `usage` is what the span itself spent, not
    its children; a client adds the children up.
    """

    id: str
    parent_id: str | None = None
    run_id: str = ""
    kind: SpanKind
    # The tool, the sub-agent, or what a model call was for (turn, compact, briefing, ...).
    name: str
    # A tool call's subject: the path, the command, the query.
    detail: str = ""
    model: str = ""
    # Who prompted the run or answered the approval.
    actor_id: str | None = None
    started_ms: int
    ended_ms: int | None = None
    status: SpanStatus = SpanStatus.RUNNING
    usage: Usage = Usage()
    # A model call: the prompt it sent, which is the context then, and the wait for a first token.
    context_tokens: int = 0
    first_ms: int | None = None
    # A tool call: the size of its result.
    chars: int = 0
    error: str = ""
    # What went in and what came out, clipped. A model call's are JSON: its request's system
    # prompt and newest messages, and its answer's text and tool calls. A tool call's are its
    # arguments as JSON and its result as text. A run's are the prompt and the last reply.
    input: str = ""
    output: str = ""


class ContextView(Model):
    tokens: int
    window: int
    compact_at: float
    # What the tokens are spent on: estimated from length, scaled to the provider's count.
    parts: tuple[ContextPart, ...] = ()
    # The share of the latest request the provider read from its cache.
    hit: float | None = None
    # False while nobody has said how much the model takes, and `window` is assumed.
    window_known: bool = True


class RunView(Model):
    id: str
    prompt_id: str
    provenance: Provenance


class TranscriptEntry(Model):
    id: str
    kind: EntryKind
    author_id: str | None = None
    text: str = ""
    tool: ToolCallView | None = None
    ok: bool | None = None
    output: str = ""
    via: str | None = None
    display: str | None = None
    # The files a prompt carried, by attachment id, so a client can show them on the message.
    attachments: tuple[str, ...] = ()


class TextSelection(Model):
    """Text someone has selected, as offsets into the text of one item on screen.

    The anchor names the item (a feed entry or a canvas document); every client lays
    out the same items, so the offsets point at the same words for everyone.
    """

    anchor: str = Field(min_length=1, max_length=200)
    start: int = Field(ge=0, le=1_000_000)
    end: int = Field(ge=0, le=1_000_000)


BOARD_STROKES_LIMIT: Final = 2000
BOARD_POINTS_LIMIT: Final = 4000
# All strokes together keep this many numbers at most, so a snapshot of the board stays near 1.5 MB,
# well under the 4 MiB a message may carry; the oldest strokes go first.
BOARD_TOTAL_POINTS: Final = 200_000
# Four decimals place a point within a tenth of a pixel on a 1000 px board.
BOARD_DECIMALS: Final = 4

# The board reaches this far from its origin in every direction, in board widths: wide enough to
# pan around like an endless canvas, small enough to keep a mark's numbers short.
BOARD_REACH: Final = 20
# A point on the shared board, measured in board widths on both axes; one width is about what a
# side panel shows across at 100%, and x and y may run negative.
Unit = Annotated[float, Field(ge=-BOARD_REACH, le=BOARD_REACH)]
Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]


class BoardShape(StrEnum):
    PEN = "pen"
    LINE = "line"
    ARROW = "arrow"
    RECT = "rect"
    ELLIPSE = "ellipse"
    TEXT = "text"
    IMAGE = "image"
    # Drawn like a pen, it wipes out what lies under it instead of adding ink.
    ERASE = "erase"


BOARD_TEXT_CHARS: Final = 500


class BoardStroke(Model):
    """One mark on the shared board; points are x0, y0, x1, y1, … in board units.

    A pen keeps every point, a shape or an image its two corners, a text the point it starts at.
    An image names the attachment that holds its picture.
    """

    id: str
    author_id: str
    kind: BoardShape = BoardShape.PEN
    color: Color
    width: float = Field(ge=0.5, le=40)
    points: tuple[Unit, ...] = Field(min_length=2, max_length=BOARD_POINTS_LIMIT)
    text: str | None = Field(default=None, max_length=BOARD_TEXT_CHARS)
    image: str | None = None


class BoardView(Model):
    open: bool = False
    strokes: tuple[BoardStroke, ...] = ()


class AppPlace(StrEnum):
    """A part of the app the agent opens for the host (ADR 0064)."""

    TERMINAL = "terminal"
    PREVIEW = "preview"
    BOARD = "board"
    CHANGES = "changes"
    CHAPTERS = "chapters"
    REVIEW = "review"
    TRACE = "trace"
    PEOPLE = "people"
    INVITE = "invite"
    CONNECTORS = "connectors"
    SKILLS = "skills"
    RULES = "rules"
    FILE = "file"
    TASK = "task"
    TASKS = "tasks"
    TEAM_FILE = "team_file"
    TEAM_FILES = "team_files"
    CONTEXT = "context"
    CHAT = "chat"
    INBOX = "inbox"
    SETTINGS = "settings"


class BrowserAct(StrEnum):
    """What the agent does in the pages of the host's app (ADR 0065)."""

    OPEN = "open"
    PAGE = "page"
    PICTURE = "picture"
    CONSOLE = "console"
    TABS = "tabs"
    CLICK = "click"
    HOVER = "hover"
    TYPE = "type"
    PRESS = "press"
    CHOOSE = "choose"
    SCROLL = "scroll"
    BACK = "back"
    RESIZE = "resize"
    CLOSE = "close"


class CursorSurface(StrEnum):
    BOARD = "board"
    # A site the agent wrote, shown in the canvas: x runs across its width and y down the page, both
    # in widths of the page, so a pointer lands on the same spot at any window size.
    PREVIEW = "preview"


class BoardCursor(Model):
    """Where someone points on the board or the site preview; with ink, the pen draws."""

    x: Unit
    y: Unit
    surface: CursorSurface = CursorSurface.BOARD
    ink: bool = False
    color: Color | None = None
    width: float | None = Field(default=None, ge=0.5, le=40)


class ChatEntry(Model):
    id: str
    author_id: str
    text: str
    ts: datetime
    to: str | None = None
    mentions: tuple[str, ...] = ()
    # Posted in mention mode to the whole room: the agent reads it before its next run.
    agent_sees: bool = False


class JoinRequestView(Model):
    id: str
    name: str
    client: str
    requested_at: datetime


class AccessDecision(StrEnum):
    GRANTED = "granted"
    DENIED = "denied"


class AccessRequestView(Model):
    participant_id: str
    name: str
    note: str | None = None
    requested_at: datetime


class BriefingSharing(StrEnum):
    OFF = "off"
    ASK = "ask"
    ORGANIZATION = "team"


class BriefingDecision(StrEnum):
    GRANTED = "granted"
    DENIED = "denied"


class BriefingRequestView(Model):
    id: str
    participant_id: str
    name: str
    focus: str | None = None
    update: bool = False
    requested_at: datetime


class BriefingImportView(Model):
    id: str
    source: str
    as_of_seq: int | None = None
    chars: int
    at: datetime


class PreviewView(Model):
    """What the shared preview shows: the host's own server by `port` and `path`, which guests reach
    through the relay, or a site by `url`, which each viewer's browser loads itself."""

    id: str
    port: int | None = Field(default=None, ge=1, le=65535)
    path: str = Field(default="/", min_length=1, max_length=PREVIEW_URL_CHARS)
    url: str | None = Field(default=None, max_length=PREVIEW_URL_CHARS)
    title: str = Field(min_length=1, max_length=80)
    by_agent: bool = False

    @model_validator(mode="after")
    def _one_target(self) -> Self:
        if (self.port is None) == (self.url is None):
            raise ValueError("a preview shows either a port or a url")
        return self


# The agent asks a person: one to four questions, each with two to four answers to pick from.
QUESTION_ITEMS: Final = 4
QUESTION_OPTIONS: Final = 4


# An answer's label is read in full in every client (the cards wrap it), so a sentence fits.
QUESTION_LABEL: Final = 200


class QuestionOption(Model):
    label: str = Field(min_length=1, max_length=QUESTION_LABEL)
    description: str = Field(default="", max_length=300)


class QuestionItem(Model):
    question: str = Field(min_length=1, max_length=500)
    # A short tag the clients show above the question, like "Database" or "Scope".
    header: str = Field(default="", max_length=24)
    options: tuple[QuestionOption, ...] = Field(min_length=2, max_length=QUESTION_OPTIONS)
    multi_select: bool = False


class QuestionView(Model):
    """A question from the agent that waits on the person whose prompt it is working on."""

    id: str
    asked_of: str
    items: tuple[QuestionItem, ...] = Field(min_length=1, max_length=QUESTION_ITEMS)
    asked_at: datetime
    # Put to the whole room: anyone who may prompt answers, and the first answer stands.
    # `asked_of` is then the person whose prompt the agent is working on.
    everyone: bool = False


class HelperView(Model):
    """A participant who lends their own agent: the host's agent may hand them a task."""

    participant_id: str
    # What runs on their computer, as they describe it, like "Claude Code".
    agent: str = Field(min_length=1, max_length=60)
    since: datetime


class DelegationStatus(StrEnum):
    WAITING = "waiting"
    WORKING = "working"


class DelegationOutcome(StrEnum):
    DONE = "done"
    DECLINED = "declined"
    FAILED = "failed"
    CANCELLED = "cancelled"
    EXPIRED = "expired"


class DelegationKind(StrEnum):
    """What a teammate's agent is asked for. A task may change things on their computer, under their
    own approvals; a question is answered by reading only."""

    TASK = "task"
    QUESTION = "question"


class DelegationView(Model):
    """A task the host's agent handed to a teammate's agent, or a question it asked it, until the
    report comes back."""

    id: str
    to: str
    task: str
    kind: DelegationKind = DelegationKind.TASK
    status: DelegationStatus = DelegationStatus.WAITING
    requested_at: datetime


class PeerRequestView(Model):
    """Another session of the organization asks this session's agent, and waits for the host to let
    it."""

    id: str
    participant_id: str
    # Whose session it is, and the repository it works on, as that session says.
    name: str
    from_repo: str | None = None
    text: str
    asked_at: datetime


class SessionState(Model):
    preview: PreviewView | None = None
    last_seq: int = 0
    prompt_mode: PromptMode = PromptMode.OPEN
    # Participants the host let answer a tool call, besides the host: once or reject, never a rule.
    approvers: tuple[str, ...] = ()
    # Participants the host trusts like danger mode: their own runs write and run unasked. Only
    # for this start of the session, and never for a colleague's inbox item or a mixed run.
    trusted: tuple[str, ...] = ()
    # An offer of the host's seat to a participant; None when nobody is taking it over.
    handover: HandoverView | None = None
    # How many times the host's seat has changed hands. What the first host wrote is, to the next
    # one, what a guest wrote (ADR 0019), so a session that has been handed over asks more.
    handovers: int = 0
    guest_agent: GuestAgent = GuestAgent.HOST
    # The agent answers every message unless the host turns on mention mode.
    chat_mode: ChatMode = ChatMode.ALL
    permission_mode: PermissionMode = PermissionMode.DEFAULT
    admission: AdmissionMode = AdmissionMode.APPROVE
    join_requests: dict[str, JoinRequestView] = Field(default_factory=dict[str, JoinRequestView])
    access_requests: dict[str, AccessRequestView] = Field(
        default_factory=dict[str, AccessRequestView]
    )
    briefing_sharing: BriefingSharing = BriefingSharing.ASK
    briefing_requests: dict[str, BriefingRequestView] = Field(
        default_factory=dict[str, BriefingRequestView]
    )
    briefings_imported: tuple[BriefingImportView, ...] = ()
    participants: dict[str, Participant] = Field(default_factory=dict[str, Participant])
    # The names of who was put out, by id: what they wrote stays, also in a branch of the session.
    departed: dict[str, str] = Field(default_factory=dict[str, str])
    proposals: dict[str, ProposalView] = Field(default_factory=dict[str, ProposalView])
    approvals: dict[str, ApprovalView] = Field(default_factory=dict[str, ApprovalView])
    questions: dict[str, QuestionView] = Field(default_factory=dict[str, QuestionView])
    helpers: dict[str, HelperView] = Field(default_factory=dict[str, HelperView])
    delegations: dict[str, DelegationView] = Field(default_factory=dict[str, DelegationView])
    peer_requests: dict[str, PeerRequestView] = Field(default_factory=dict[str, PeerRequestView])
    attachments: dict[str, AttachmentMeta] = Field(default_factory=dict[str, AttachmentMeta])
    policy: tuple[PolicyRuleView, ...] = ()
    skills: tuple[SkillView, ...] = ()
    context: ContextView | None = None
    mcp: tuple[McpServerView, ...] = ()
    usage: tuple[UsageLine, ...] = ()
    agents: tuple[AgentView, ...] = ()
    steps: tuple[StepView, ...] = ()
    background: tuple[BackgroundView, ...] = ()
    loaded_tools: tuple[str, ...] = ()
    plugins: tuple[PluginView, ...] = ()
    commands: tuple[PluginCommandView, ...] = ()
    plugin_lines: tuple[PluginLine, ...] = ()
    queue: tuple[QueuedPrompt, ...] = ()
    agent: str = ""
    fast_agent: str = ""
    summary: str | None = None
    run: RunView | None = None
    transcript: tuple[TranscriptEntry, ...] = ()
    chat: tuple[ChatEntry, ...] = ()
    board: BoardView = Field(default_factory=BoardView)
