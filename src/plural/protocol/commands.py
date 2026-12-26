from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from plural.protocol.hub import TASK_FILES_MAX, InboxAttachment, InboxKind
from plural.protocol.models import (
    BOARD_POINTS_LIMIT,
    BOARD_TEXT_CHARS,
    AdmissionMode,
    ApprovalDecision,
    BoardCursor,
    BoardShape,
    BriefingSharing,
    ChatMode,
    Color,
    Delivery,
    GuestAgent,
    Model,
    PermissionMode,
    PolicyAction,
    PromptMode,
    ProposalDecision,
    Role,
    SkillScope,
    TaskOrigin,
    TextSelection,
    Unit,
)
from plural.protocol.preview import (
    PREVIEW_URL_CHARS,
    LocalTarget,
    PreviewTarget,
    preview_target,
)
from plural.protocol.remote import Key32

MAX_PROMPT_CHARS = 32_000
# Longer than a prompt: it may hold the text of a whole change.
MAX_ASIDE_CHARS = 200_000
MAX_CHAT_CHARS = 2_000
MAX_BRIEFING_CHARS = 20_000
MAX_MENTIONS = 20
BROWSER_TEXT_CHARS = 60_000
# With its envelope it stays under what one message may hold.
BROWSER_PICTURE_CHARS = 2_500_000


class ClientInfo(Model):
    kind: str
    version: str


class HubProof(Model):
    """How a member of an organization joins a shared room (ADR 0025): the hub's pass and a
    signature by the key it names."""

    room_pass: str = Field(min_length=1, max_length=2048)
    url: str = Field(min_length=8, max_length=300)
    ts: int = Field(ge=0)
    nonce: str = Field(min_length=8, max_length=64)
    proof: str = Field(min_length=1, max_length=200)


class DeviceProof(Model):
    """A device with host rights on the host's computer, proven on this connection (ADR 0039)."""

    key: Key32
    signature: str = Field(min_length=1, max_length=128)
    # What the device says it is, for the question on the computer when it is new there.
    name: str | None = Field(default=None, max_length=60)


class SessionHello(Model):
    type: Literal["session.hello"] = "session.hello"
    client: ClientInfo
    name: str | None = Field(default=None, min_length=1, max_length=40)
    invite: str | None = None
    join: str | None = None
    hub: HubProof | None = None
    device: DeviceProof | None = None
    token: str | None = None
    # Someone is at the door: when their token ran out, the host is asked to let them in again. A
    # client that only looks after its rooms leaves this out and is refused, so it never rings.
    knock: bool = False
    since: int | None = Field(default=None, ge=0)
    # How many times the client saw the host's seat change hands: `since` counts in that host's log.
    handovers: int = Field(default=0, ge=0)


class HistoryGet(Model):
    type: Literal["history.get"] = "history.get"
    before_seq: int | None = Field(default=None, ge=1)
    limit: int = Field(default=100, ge=1, le=500)


class PromptSubmit(Model):
    type: Literal["prompt.submit"] = "prompt.submit"
    text: str = Field(min_length=1, max_length=MAX_PROMPT_CHARS)
    attachments: tuple[str, ...] = ()
    delivery: Delivery = Delivery.NOW
    client_request_id: str | None = Field(default=None, max_length=64)
    # The run this prompt starts may only read (`Provenance.read_only`): a way to ask for less,
    # so anyone who may prompt may set it. Refused where the prompt would wait as a proposal.
    read_only: bool = False


class ChatSend(Model):
    type: Literal["chat.send"] = "chat.send"
    text: str = Field(min_length=1, max_length=MAX_CHAT_CHARS)
    to: str | None = None
    mentions: tuple[str, ...] = ()


class ProposalDecide(Model):
    type: Literal["proposal.decide"] = "proposal.decide"
    proposal_id: str
    decision: ProposalDecision
    edited_text: str | None = Field(default=None, min_length=1, max_length=MAX_PROMPT_CHARS)


class ApprovalRespond(Model):
    type: Literal["approval.respond"] = "approval.respond"
    approval_id: str
    decision: ApprovalDecision


class ApproverSet(Model):
    type: Literal["approver.set"] = "approver.set"
    participant_id: str
    enabled: bool


class TrustedSet(Model):
    """The host trusts a participant: what their own prompts start runs as in danger mode."""

    type: Literal["trusted.set"] = "trusted.set"
    participant_id: str
    enabled: bool


class HostHandoverOffer(Model):
    type: Literal["host.handover_offer"] = "host.handover_offer"
    participant_id: str


class HostHandoverAnswer(Model):
    """The offered participant's answer; to accept, a key to seal to and their host key."""

    type: Literal["host.handover_answer"] = "host.handover_answer"
    accept: bool
    seal_key: str | None = Field(default=None, min_length=40, max_length=64)
    host_key: str | None = Field(default=None, min_length=40, max_length=64)


class HostHandoverFetch(Model):
    type: Literal["host.handover_fetch"] = "host.handover_fetch"
    part: int = Field(ge=0, le=100_000)


class HostHandoverReady(Model):
    """The successor has the session, checked it, and is ready to open the room."""

    type: Literal["host.handover_ready"] = "host.handover_ready"


class HostHandoverCancel(Model):
    type: Literal["host.handover_cancel"] = "host.handover_cancel"


class RunAbort(Model):
    type: Literal["run.abort"] = "run.abort"


class InviteCreate(Model):
    type: Literal["invite.create"] = "invite.create"
    role: Role = Role.PARTICIPANT
    ttl_s: int = Field(default=3600, ge=60, le=86_400)
    reusable: bool = False
    # One link for anyone to watch with, the same each time it is asked for until it expires.
    watching: bool = False
    client_request_id: str | None = Field(default=None, max_length=64)


class ImportLink(Model):
    """Ask for the address a chat service sends its chats to."""

    type: Literal["import.link"] = "import.link"


class JoinDecide(Model):
    type: Literal["join.decide"] = "join.decide"
    request_id: str
    decision: Literal["allow", "viewer", "deny"]


class LinkRevoke(Model):
    type: Literal["link.revoke"] = "link.revoke"


class AdmissionSet(Model):
    type: Literal["link.set_admission"] = "link.set_admission"
    mode: AdmissionMode


class AccessRequest(Model):
    type: Literal["access.request"] = "access.request"
    note: str | None = Field(default=None, min_length=1, max_length=200)


class BriefingRequest(Model):
    type: Literal["briefing.request"] = "briefing.request"
    focus: str | None = Field(default=None, min_length=1, max_length=300)
    update: bool = False


class BriefingDecide(Model):
    type: Literal["briefing.decide"] = "briefing.decide"
    request_id: str
    decision: Literal["allow", "deny"]


class BriefingSharingSet(Model):
    type: Literal["session.set_briefing_sharing"] = "session.set_briefing_sharing"
    mode: BriefingSharing


class BriefingImport(Model):
    type: Literal["briefing.import"] = "briefing.import"
    source: str = Field(pattern=r"^\w[\w .@#-]{0,79}$")
    as_of_seq: int | None = Field(default=None, ge=0)
    text: str = Field(min_length=1, max_length=MAX_BRIEFING_CHARS)


class AccessDecide(Model):
    type: Literal["access.decide"] = "access.decide"
    participant_id: str
    decision: Literal["allow", "deny"]


class ParticipantSetRole(Model):
    type: Literal["participant.set_role"] = "participant.set_role"
    participant_id: str
    role: Role


class ParticipantRevoke(Model):
    type: Literal["participant.revoke"] = "participant.revoke"
    participant_id: str


class ContextCompact(Model):
    type: Literal["context.compact"] = "context.compact"


class SessionFork(Model):
    """Copy this session into a new one: all of it, or what came before one prompt."""

    type: Literal["session.fork"] = "session.fork"
    title: str | None = Field(default=None, max_length=200)
    # The prompt to fork before: the copy ends right before it was accepted.
    before_prompt_id: str | None = Field(default=None, max_length=64)


class GuestAgentSet(Model):
    type: Literal["session.set_guest_agent"] = "session.set_guest_agent"
    mode: GuestAgent


class PromptModeSet(Model):
    type: Literal["session.set_prompt_mode"] = "session.set_prompt_mode"
    mode: PromptMode


class ChatModeSet(Model):
    type: Literal["session.set_chat_mode"] = "session.set_chat_mode"
    mode: ChatMode


class PermissionModeSet(Model):
    type: Literal["session.set_permission_mode"] = "session.set_permission_mode"
    mode: PermissionMode


class TraceGet(Model):
    """Ask for what a run did, as spans. Without a run, the latest one; `everything` asks for
    the spans of every run instead, for a picture of the whole session."""

    type: Literal["trace.get"] = "trace.get"
    run_id: str | None = Field(default=None, max_length=64)
    everything: bool = False


class AgentAsk(Model):
    """One question to the session's agent, outside the conversation: it answers from what it knows,
    calls no tools, and neither the question nor the answer is added to the session."""

    type: Literal["agent.ask"] = "agent.ask"
    request_id: str = Field(min_length=1, max_length=64)
    question: str = Field(min_length=1, max_length=MAX_ASIDE_CHARS)


class SkillsSearch(Model):
    type: Literal["skills.search"] = "skills.search"
    query: str = Field(min_length=1, max_length=100)


class SkillsInstall(Model):
    type: Literal["skills.install"] = "skills.install"
    package: str = Field(min_length=3, max_length=200)
    scope: SkillScope = SkillScope.PROJECT


class SkillsRemove(Model):
    type: Literal["skills.remove"] = "skills.remove"
    name: str = Field(min_length=1, max_length=64)


class SkillsSwitch(Model):
    """Turns an installed skill on or off for every session on the host's computer."""

    type: Literal["skills.switch"] = "skills.switch"
    name: str = Field(min_length=1, max_length=64)
    on: bool


class McpAdd(Model):
    type: Literal["mcp.add"] = "mcp.add"
    name: str = Field(min_length=1, max_length=32)
    command: str | None = Field(default=None, max_length=500)
    args: tuple[str, ...] = ()
    url: str | None = Field(default=None, max_length=500)
    env: dict[str, str] = Field(default_factory=dict[str, str])
    headers: dict[str, str] = Field(default_factory=dict[str, str])
    scope: SkillScope = SkillScope.PROJECT


class McpRemove(Model):
    type: Literal["mcp.remove"] = "mcp.remove"
    name: str = Field(min_length=1, max_length=32)


class McpToggle(Model):
    type: Literal["mcp.toggle"] = "mcp.toggle"
    name: str = Field(min_length=1, max_length=32)
    enabled: bool
    # The digest of the McpServerView the person was looking at: enabling a server of the workspace
    # is refused when its configuration is another one by now. Without it, nothing is compared.
    digest: str | None = Field(default=None, max_length=64)


class FilesRestore(Model):
    """Puts the files the agent changed back to how they were before a prompt."""

    type: Literal["files.restore"] = "files.restore"
    before_prompt_id: str = Field(min_length=1, max_length=64)


class McpRestart(Model):
    type: Literal["mcp.restart"] = "mcp.restart"
    name: str = Field(min_length=1, max_length=32)


class McpImport(Model):
    type: Literal["mcp.import"] = "mcp.import"


class BackgroundStop(Model):
    """Stops a command the agent left running."""

    type: Literal["background.stop"] = "background.stop"
    id: str = Field(min_length=1, max_length=20)


class AgentsCreate(Model):
    type: Literal["agents.create"] = "agents.create"
    name: str = Field(min_length=1, max_length=64)
    description: str = Field(min_length=1, max_length=300)
    prompt: str = Field(min_length=1, max_length=8000)
    tools: tuple[str, ...] = ()
    model: Literal["fast", "main"] = "fast"
    scope: SkillScope = SkillScope.PROJECT


class AgentsToggle(Model):
    type: Literal["agents.toggle"] = "agents.toggle"
    name: str = Field(min_length=1, max_length=64)
    enabled: bool


class AgentsRemove(Model):
    type: Literal["agents.remove"] = "agents.remove"
    name: str = Field(min_length=1, max_length=64)


class CommandRun(Model):
    type: Literal["command.run"] = "command.run"
    name: str = Field(min_length=1, max_length=32)
    args: str = Field(default="", max_length=MAX_PROMPT_CHARS)


class PluginsReload(Model):
    type: Literal["plugins.reload"] = "plugins.reload"


class PluginsCreate(Model):
    type: Literal["plugins.create"] = "plugins.create"
    name: str = Field(min_length=1, max_length=32, pattern=r"^[a-z][a-z0-9_-]*$")


class PluginsRemove(Model):
    type: Literal["plugins.remove"] = "plugins.remove"
    name: str = Field(min_length=1, max_length=32, pattern=r"^[a-z][a-z0-9_-]*$")


class PluginAnswer(Model):
    """The answer to a plugin's question; no value means the person closed it."""

    type: Literal["plugin.answer"] = "plugin.answer"
    ask_id: str = Field(min_length=1, max_length=64)
    value: str | None = Field(default=None, max_length=4000)


class TypingSet(Model):
    type: Literal["presence.typing"] = "presence.typing"
    typing: bool


class SelectionSet(Model):
    type: Literal["presence.select"] = "presence.select"
    selection: TextSelection | None


class CursorSet(Model):
    type: Literal["presence.cursor"] = "presence.cursor"
    cursor: BoardCursor | None


class BoardOpen(Model):
    type: Literal["board.open"] = "board.open"
    open: bool


class BoardDraw(Model):
    type: Literal["board.draw"] = "board.draw"
    kind: BoardShape = BoardShape.PEN
    text: str | None = Field(default=None, min_length=1, max_length=BOARD_TEXT_CHARS)
    image: str | None = Field(default=None, max_length=64)
    color: Color
    width: float = Field(ge=0.5, le=40)
    points: tuple[Unit, ...] = Field(min_length=2, max_length=BOARD_POINTS_LIMIT)


class BoardMove(Model):
    """Moves or resizes a mark: its points, the same kind and count as before."""

    type: Literal["board.move"] = "board.move"
    stroke_id: str
    points: tuple[Unit, ...] = Field(min_length=2, max_length=BOARD_POINTS_LIMIT)


class PreviewSet(Model):
    """The host shares one loopback HTTP server by `port`, or a page by `url`; neither stops it.

    A `url` is absolute http(s), without a user name or password; one on the host's own computer
    (`http://localhost:3000/docs`) is that port and path. The title defaults to the address."""

    type: Literal["preview.set"] = "preview.set"
    port: int | None = Field(default=None, ge=1, le=65535)
    url: str | None = Field(default=None, min_length=1, max_length=PREVIEW_URL_CHARS)
    title: str | None = Field(default=None, min_length=1, max_length=80)

    @model_validator(mode="after")
    def _valid_target(self) -> Self:
        if self.port is not None and self.url is not None:
            raise ValueError("send either a port or a url")
        if self.url is not None:
            preview_target(self.url)
        return self

    def target(self) -> PreviewTarget | None:
        if self.url is not None:
            return preview_target(self.url)
        return LocalTarget(port=self.port) if self.port is not None else None


class PreviewOpen(Model):
    """Asks for this participant's own link to the shared server, answered with `preview.opened`."""

    type: Literal["preview.open"] = "preview.open"
    preview_id: str = Field(min_length=1, max_length=64)


class BrowserOffer(Model):
    """The host's app on this computer has a browser the agent may work in (ADR 0065). Sent again
    on each connection; the last one that offers is the one asked."""

    type: Literal["browser.offer"] = "browser.offer"


class BrowserAnswer(Model):
    """What came of a `browser.asked`: words for the agent, and a picture when one was asked for."""

    type: Literal["browser.answer"] = "browser.answer"
    ask_id: str = Field(min_length=1, max_length=64)
    ok: bool
    text: str = Field(max_length=BROWSER_TEXT_CHARS)
    # The tab it was done in, and the site that tab shows now, as `browser.asked` names one.
    tab: int | None = None
    site: str | None = Field(default=None, max_length=300)
    # A JPEG in base64.
    picture_b64: str | None = Field(default=None, max_length=BROWSER_PICTURE_CHARS)


class AttachmentFetch(Model):
    """Asks for a picture: one on the board, one a prompt or proposal of this session carried, or
    one the asker attached. Only pictures are handed out, never other files."""

    type: Literal["attachment.fetch"] = "attachment.fetch"
    attachment_id: str = Field(max_length=64)


class BoardErase(Model):
    type: Literal["board.erase"] = "board.erase"
    stroke_id: str


class BoardClear(Model):
    """Clears the board; with mine, only the sender's own marks, which anyone who draws may do."""

    type: Literal["board.clear"] = "board.clear"
    mine: bool = False


class QueueCancel(Model):
    type: Literal["queue.cancel"] = "queue.cancel"
    prompt_id: str


class PolicyAdd(Model):
    type: Literal["policy.add"] = "policy.add"
    tool: str = Field(min_length=1, max_length=40)
    pattern: str = Field(min_length=1, max_length=200)
    action: PolicyAction


class PolicyRemove(Model):
    type: Literal["policy.remove"] = "policy.remove"
    rule_id: str


class FileAttach(Model):
    """Attaches a file. One too big for a WebSocket frame comes in `parts`, in order, each with
    the sha256 of the whole file; the room hears of it once the last part is in."""

    type: Literal["file.attach"] = "file.attach"
    name: str = Field(min_length=1, max_length=255)
    content_b64: str
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    part: int = Field(default=0, ge=0, lt=64)
    parts: int = Field(default=1, ge=1, le=64)


class QuestionAnswer(Model):
    """Answers the agent's question, one answer per item; no answers skips it."""

    type: Literal["question.answer"] = "question.answer"
    question_id: str = Field(min_length=1, max_length=64)
    answers: tuple[Annotated[str, Field(max_length=2000)], ...] | None = Field(
        default=None, max_length=4
    )


class HelperSet(Model):
    """Lends this person's agent to the room's agent, or stops lending it (agent None)."""

    type: Literal["helper.set"] = "helper.set"
    agent: str | None = Field(default=None, min_length=1, max_length=60)


class DelegationAccept(Model):
    type: Literal["delegation.accept"] = "delegation.accept"
    delegation_id: str = Field(min_length=1, max_length=64)


class DelegationProgress(Model):
    """A line of what the lent agent is doing; shown live and not kept."""

    type: Literal["delegation.progress"] = "delegation.progress"
    delegation_id: str = Field(min_length=1, max_length=64)
    line: str = Field(max_length=300)


class DelegationFinish(Model):
    """The lent agent's report, or why there is none; declined when the person said no."""

    type: Literal["delegation.finish"] = "delegation.finish"
    delegation_id: str = Field(min_length=1, max_length=64)
    report: str | None = Field(default=None, max_length=60_000)
    error: str | None = Field(default=None, max_length=500)
    declined: bool = False


class PeerAsk(Model):
    """Sent by another session of the organization: a question or task for this session's agent."""

    type: Literal["peer.ask"] = "peer.ask"
    text: str = Field(min_length=1, max_length=8000)
    from_repo: str | None = Field(default=None, max_length=80)


class TaskStart(Model):
    """The host's first prompt in a room made for a task they read and took (ADR 0057).

    It is their own prompt, in the permission mode they chose with it, which is never danger mode.
    Only in a room where nothing was asked yet: no earlier words come in under it.
    """

    type: Literal["task.start"] = "task.start"
    task: TaskOrigin
    text: str = Field(default="", max_length=8000)
    # The task's files that were on screen, sent before with `file.attach`, and the note of a
    # colleague who handed the work over (ADR 0063). The agent gets them marked as untrusted: only
    # the text is the host's own prompt.
    attachments: tuple[str, ...] = Field(default=(), max_length=TASK_FILES_MAX + 1)
    mode: Literal[
        PermissionMode.DEFAULT,
        PermissionMode.ACCEPT_EDITS,
        PermissionMode.SANDBOX,
        PermissionMode.AUTO,
    ]
    client_request_id: str | None = Field(default=None, min_length=1, max_length=64)


class InboxStartMode(StrEnum):
    WORK = "work"
    # The addressee's own agent only reads and writes a reply for the person to edit and send.
    DRAFT = "draft"


class InboxStart(Model):
    """The host puts a colleague's inbox item to work in this room (ADR 0026).

    The prompt runs as a guest's: under the room's policy, with the host's approvals, and never with
    the host's own authority. `item_id` makes a second start of the same item a conflict, except
    for a draft, which may be asked again. A draft runs read-only and only in a room with no run.
    """

    type: Literal["inbox.start"] = "inbox.start"
    item_id: str = Field(min_length=1, max_length=64)
    from_account: str = Field(min_length=1, max_length=64)
    from_name: str = Field(min_length=1, max_length=80)
    text: str = Field(min_length=1, max_length=8000)
    # After the current run unless the host says otherwise.
    delivery: Delivery = Delivery.FOLLOW_UP
    # What the sender attached, shown to the agent inside the same untrusted wrapper as the text.
    attachments: tuple[InboxAttachment, ...] = Field(default=(), max_length=8)
    mode: InboxStartMode = InboxStartMode.WORK
    # The item's kind: a draft of a `handoff` writes a handoff note instead of a reply.
    kind: InboxKind | None = None
    # Names the prompt in the log, so a client finds the answer to this one.
    client_request_id: str | None = Field(default=None, min_length=1, max_length=64)


class PeerDecide(Model):
    type: Literal["peer.decide"] = "peer.decide"
    request_id: str = Field(min_length=1, max_length=64)
    allow: bool


Command = Annotated[
    SessionHello
    | HistoryGet
    | PromptSubmit
    | ChatSend
    | ProposalDecide
    | ApprovalRespond
    | RunAbort
    | InviteCreate
    | ImportLink
    | JoinDecide
    | AccessRequest
    | AccessDecide
    | BriefingRequest
    | BriefingDecide
    | BriefingSharingSet
    | BriefingImport
    | LinkRevoke
    | AdmissionSet
    | ParticipantSetRole
    | ParticipantRevoke
    | ContextCompact
    | SessionFork
    | PromptModeSet
    | ApproverSet
    | TrustedSet
    | HostHandoverOffer
    | HostHandoverAnswer
    | HostHandoverFetch
    | HostHandoverReady
    | HostHandoverCancel
    | GuestAgentSet
    | PermissionModeSet
    | ChatModeSet
    | AgentAsk
    | SkillsSearch
    | TraceGet
    | SkillsInstall
    | SkillsRemove
    | SkillsSwitch
    | McpAdd
    | McpRemove
    | McpToggle
    | FilesRestore
    | McpRestart
    | McpImport
    | AgentsCreate
    | AgentsRemove
    | AgentsToggle
    | BackgroundStop
    | CommandRun
    | PluginsReload
    | PluginsCreate
    | PluginsRemove
    | PluginAnswer
    | QuestionAnswer
    | HelperSet
    | DelegationAccept
    | DelegationProgress
    | DelegationFinish
    | PeerAsk
    | PeerDecide
    | InboxStart
    | TaskStart
    | TypingSet
    | SelectionSet
    | CursorSet
    | BoardOpen
    | BoardDraw
    | BoardMove
    | AttachmentFetch
    | PreviewSet
    | PreviewOpen
    | BrowserOffer
    | BrowserAnswer
    | BoardErase
    | BoardClear
    | QueueCancel
    | PolicyAdd
    | PolicyRemove
    | FileAttach,
    Field(discriminator="type"),
]
