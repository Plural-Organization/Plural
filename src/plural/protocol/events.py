from datetime import datetime
from typing import Annotated, ClassVar, Literal

from pydantic import Field

from plural.protocol.envelope import ErrorCode
from plural.protocol.models import (
    AccessDecision,
    AccessRequestView,
    AdmissionMode,
    AgentView,
    AppPlace,
    ApprovalDecision,
    ApprovalView,
    AskKind,
    AttachmentMeta,
    BackgroundView,
    BoardCursor,
    BoardStroke,
    BriefingDecision,
    BriefingImportView,
    BriefingRequestView,
    BriefingSharing,
    BrowserAct,
    ChatMode,
    ContextView,
    DelegationOutcome,
    DelegationView,
    Delivery,
    DequeueReason,
    GuestAgent,
    HandoverEnd,
    HelperView,
    JoinDecision,
    JoinRequestView,
    McpServerView,
    Model,
    Participant,
    PeerRequestView,
    PermissionMode,
    PluginCommandView,
    PluginView,
    PolicyRuleView,
    PreviewView,
    PromptMode,
    ProposalView,
    Provenance,
    QuestionView,
    Role,
    RunEndReason,
    SessionState,
    SkillHit,
    SkillView,
    Span,
    StepView,
    TaskOrigin,
    TextSelection,
    ToolCallView,
    Usage,
    UsageLine,
)


class EventBase(Model):
    durable: ClassVar[bool] = True


class TransientEvent(EventBase):
    durable: ClassVar[bool] = False


class ParticipantJoined(EventBase):
    type: Literal["participant.joined"] = "participant.joined"
    participant: Participant


class ParticipantLeft(EventBase):
    type: Literal["participant.left"] = "participant.left"
    participant_id: str


class ParticipantSealed(EventBase):
    """Someone who is here opened or closed a device, so whether all of theirs are on the sealed
    channel changed. Whoever comes in says it with `participant.joined`."""

    type: Literal["participant.sealed"] = "participant.sealed"
    participant_id: str
    sealed: bool


class ParticipantRoleChanged(EventBase):
    type: Literal["participant.role_changed"] = "participant.role_changed"
    participant_id: str
    role: Role


class ParticipantRevoked(EventBase):
    type: Literal["participant.revoked"] = "participant.revoked"
    participant_id: str


class GuestAgentChanged(EventBase):
    type: Literal["session.guest_agent_changed"] = "session.guest_agent_changed"
    mode: GuestAgent


class PromptModeChanged(EventBase):
    type: Literal["session.prompt_mode_changed"] = "session.prompt_mode_changed"
    mode: PromptMode


class ApproverChanged(EventBase):
    type: Literal["approver.changed"] = "approver.changed"
    participant_id: str
    enabled: bool


class TrustedChanged(EventBase):
    type: Literal["trusted.changed"] = "trusted.changed"
    participant_id: str
    enabled: bool


class HostHandoverOffered(EventBase):
    type: Literal["host.handover_offered"] = "host.handover_offered"
    participant_id: str
    name: str


class HostHandoverAccepted(EventBase):
    type: Literal["host.handover_accepted"] = "host.handover_accepted"
    participant_id: str


class HostHandoverEnded(EventBase):
    type: Literal["host.handover_ended"] = "host.handover_ended"
    reason: HandoverEnd


class HostHandedOver(EventBase):
    """The host's seat is another person's now: the first event the new host writes.

    The old host goes on as `former_host_id`, a participant like the others, and the participant
    who took over leaves their old id for the seat, `p_host`. What each wrote follows them."""

    type: Literal["host.handed_over"] = "host.handed_over"
    former_host_id: str
    former_host_name: str
    participant_id: str
    name: str


class HostHandoverChunk(TransientEvent):
    """One part of the sealed session, sent only to the person taking it over."""

    type: Literal["host.handover_chunk"] = "host.handover_chunk"
    part: int
    parts: int
    data_b64: str


class HostHandoverGrant(TransientEvent):
    """The old host's signed word that the successor's key holds the room."""

    type: Literal["host.handover_grant"] = "host.handover_grant"
    statement: str


class ChatModeChanged(EventBase):
    type: Literal["session.chat_mode_changed"] = "session.chat_mode_changed"
    mode: ChatMode


class PermissionModeChanged(EventBase):
    type: Literal["session.permission_mode_changed"] = "session.permission_mode_changed"
    mode: PermissionMode


class SkillsChanged(EventBase):
    type: Literal["skills.changed"] = "skills.changed"
    skills: tuple[SkillView, ...]
    added: tuple[str, ...] = ()
    removed: tuple[str, ...] = ()


class TraceFound(TransientEvent):
    """The answer to `trace.get`: the spans asked for, and the newest runs to choose from."""

    type: Literal["trace.found"] = "trace.found"
    # The run the spans belong to; None when they are every run's.
    run_id: str | None
    spans: tuple[Span, ...]
    # The root span of each recent run, newest first.
    runs: tuple[Span, ...] = ()


class AgentAnswered(TransientEvent):
    """The answer to `agent.ask`, for whoever asked alone. It is not logged."""

    type: Literal["agent.answered"] = "agent.answered"
    request_id: str
    text: str
    # Why there is no answer; `text` is empty then.
    problem: str | None = None


class SkillsFound(TransientEvent):
    type: Literal["skills.found"] = "skills.found"
    query: str
    hits: tuple[SkillHit, ...]


class PluginContextAdded(EventBase):
    """A plugin's before_run hook gave the agent context ahead of the run's prompt."""

    type: Literal["plugin.context"] = "plugin.context"
    run_id: str
    plugin: str
    text: str


class PluginLineSet(EventBase):
    """A plugin's status line changed; empty text removes it."""

    type: Literal["plugin.line"] = "plugin.line"
    plugin: str
    text: str


class PluginAsked(TransientEvent):
    """A plugin command asks whoever ran it a question. Only they get it; it is not logged."""

    type: Literal["plugin.asked"] = "plugin.asked"
    ask_id: str
    command: str
    kind: AskKind
    title: str
    options: tuple[str, ...] = ()
    default: str = ""


class PluginNotified(TransientEvent):
    """A short toast from a plugin command for the person who ran it."""

    type: Literal["plugin.notified"] = "plugin.notified"
    command: str
    text: str


class PluginShown(TransientEvent):
    """What a plugin command shows the person who ran it, and nobody else. It is not logged."""

    type: Literal["plugin.shown"] = "plugin.shown"
    command: str
    title: str
    text: str


class AgentChanged(EventBase):
    type: Literal["agent.changed"] = "agent.changed"
    agent: str
    fast: str = ""


class AdmissionChanged(EventBase):
    type: Literal["link.admission_changed"] = "link.admission_changed"
    mode: AdmissionMode


class JoinRequested(EventBase):
    type: Literal["join.requested"] = "join.requested"
    request: JoinRequestView


class JoinResolved(EventBase):
    type: Literal["join.resolved"] = "join.resolved"
    request_id: str
    decision: JoinDecision
    decided_by: str | None = None


class AccessRequested(EventBase):
    type: Literal["access.requested"] = "access.requested"
    request: AccessRequestView


class AccessResolved(EventBase):
    type: Literal["access.resolved"] = "access.resolved"
    participant_id: str
    decision: AccessDecision
    decided_by: str | None = None


class BriefingRequested(EventBase):
    type: Literal["briefing.requested"] = "briefing.requested"
    request: BriefingRequestView


class BriefingResolved(EventBase):
    type: Literal["briefing.resolved"] = "briefing.resolved"
    request_id: str
    participant_id: str
    decision: BriefingDecision
    decided_by: str | None = None


class BriefingDelivered(EventBase):
    type: Literal["briefing.delivered"] = "briefing.delivered"
    request_id: str
    to: str
    text: str = ""
    as_of_seq: int = 0
    update: bool = False
    error: str | None = None


class BriefingSharingChanged(EventBase):
    type: Literal["briefing.sharing_changed"] = "briefing.sharing_changed"
    mode: BriefingSharing


class BriefingImported(EventBase):
    type: Literal["briefing.imported"] = "briefing.imported"
    item: BriefingImportView
    text: str


class JoinPending(TransientEvent):
    type: Literal["session.pending"] = "session.pending"
    waiting: int = 1
    # A new device of the host's waits for a yes on the host's computer (ADR 0039).
    device: bool = False


class JoinRefused(TransientEvent):
    type: Literal["session.refused"] = "session.refused"
    reason: str


class PromptDequeued(EventBase):
    type: Literal["prompt.dequeued"] = "prompt.dequeued"
    prompt_id: str
    reason: DequeueReason


class ParticipantTyping(TransientEvent):
    type: Literal["participant.typing"] = "participant.typing"
    participant_id: str
    typing: bool


class RelayStatus(TransientEvent):
    """Whether the relay is holding this host's room. `reason` says why not, for the person."""

    type: Literal["relay.status"] = "relay.status"
    connected: bool
    reason: str | None = None
    retry_in_s: float | None = None


class ParticipantSelected(TransientEvent):
    type: Literal["participant.selected"] = "participant.selected"
    participant_id: str
    selection: TextSelection | None


class ParticipantCursor(TransientEvent):
    type: Literal["participant.cursor"] = "participant.cursor"
    participant_id: str
    cursor: BoardCursor | None


class BoardOpened(EventBase):
    type: Literal["board.opened"] = "board.opened"
    open: bool
    by: str


class BoardStroked(EventBase):
    type: Literal["board.stroked"] = "board.stroked"
    stroke: BoardStroke


class BoardMoved(EventBase):
    type: Literal["board.moved"] = "board.moved"
    stroke_id: str
    points: tuple[float, ...]


class PreviewChanged(EventBase):
    type: Literal["preview.changed"] = "preview.changed"
    preview: PreviewView | None


class PreviewOpened(TransientEvent):
    """The requester's own link to the shared server, relative to the relay the session runs on."""

    type: Literal["preview.opened"] = "preview.opened"
    preview_id: str
    path: str


class AppAsked(TransientEvent):
    """The agent asks the host's own app to open a part of itself (ADR 0064), sent only to the
    host. It is not logged, and changes nothing by itself."""

    type: Literal["app.asked"] = "app.asked"
    place: AppPlace
    # A path in the workspace, or the id of a task, a file or a channel, as `place` says.
    target: str | None = None
    # Of the channel that `target` is.
    organization: str | None = None


class BrowserAsked(TransientEvent):
    """The agent works in a page of the host's app (ADR 0065). It goes only to the app that offered
    its browser, which answers with `browser.answer`. It is not logged."""

    type: Literal["browser.asked"] = "browser.asked"
    ask_id: str
    act: BrowserAct
    # The app's own number of a tab; the agent's last one without it.
    tab: int | None = None
    url: str | None = None
    new_tab: bool = False
    # What to act on: a number the last reading of the page gave, or a point of its picture.
    ref: int | None = None
    x: int | None = None
    y: int | None = None
    text: str | None = None
    # A page that asks "are you sure?" while this is done is told yes.
    accept: bool = False
    # The page the act was allowed on: it is refused when the tab is somewhere else by now.
    site: str | None = None
    # The sites the agent may read; pages of this computer need no mention.
    sites: tuple[str, ...] = ()


class AttachmentData(TransientEvent):
    """A picture someone asked for with attachment.fetch, sent only to them."""

    type: Literal["attachment.data"] = "attachment.data"
    attachment_id: str
    media_type: str
    content_b64: str


class BoardErased(EventBase):
    type: Literal["board.erased"] = "board.erased"
    stroke_id: str


class BoardCleared(EventBase):
    """The board lost every mark, or only the marks of author_id when it is set."""

    type: Literal["board.cleared"] = "board.cleared"
    by: str
    author_id: str | None = None


class ChatPosted(EventBase):
    type: Literal["chat.posted"] = "chat.posted"
    message_id: str
    author_id: str
    text: str
    to: str | None = None
    mentions: tuple[str, ...] = ()
    agent_sees: bool = False


class ProposalCreated(EventBase):
    type: Literal["proposal.created"] = "proposal.created"
    proposal: ProposalView


class ProposalApproved(EventBase):
    type: Literal["proposal.approved"] = "proposal.approved"
    proposal_id: str
    decided_by: str
    text: str


class ProposalRejected(EventBase):
    type: Literal["proposal.rejected"] = "proposal.rejected"
    proposal_id: str
    decided_by: str


class PromptAccepted(EventBase):
    type: Literal["prompt.accepted"] = "prompt.accepted"
    prompt_id: str
    author_id: str
    text: str
    delivery: Delivery
    provenance: Provenance
    attachments: tuple[str, ...] = ()
    # A plugin's prompt: the command that sent it, and the short text the room sees in place of
    # the full one the agent gets.
    via: str | None = None
    display: str | None = None
    client_request_id: str | None = None
    # The words are a team's task, which the author read and took (ADR 0057).
    task: TaskOrigin | None = None


class RunStarted(EventBase):
    type: Literal["run.started"] = "run.started"
    run_id: str
    prompt_id: str
    provenance: Provenance


class RunEnded(EventBase):
    type: Literal["run.ended"] = "run.ended"
    run_id: str
    reason: RunEndReason
    usage: Usage = Usage()
    error: str | None = None


class MessageStarted(EventBase):
    type: Literal["message.started"] = "message.started"
    run_id: str
    message_id: str


class MessageDelta(TransientEvent):
    type: Literal["message.delta"] = "message.delta"
    message_id: str
    text: str
    thinking: bool = False


class MessageEnded(EventBase):
    type: Literal["message.ended"] = "message.ended"
    run_id: str
    message_id: str
    text: str
    thinking: str = ""


class ContextCompacting(TransientEvent):
    type: Literal["context.compacting"] = "context.compacting"
    run_id: str
    tokens_before: int


class AgentsChanged(EventBase):
    type: Literal["agents.changed"] = "agents.changed"
    agents: tuple[AgentView, ...]


class UsageRecorded(EventBase):
    type: Literal["usage.recorded"] = "usage.recorded"
    lines: tuple[UsageLine, ...]


class McpChanged(EventBase):
    type: Literal["mcp.changed"] = "mcp.changed"
    servers: tuple[McpServerView, ...]


class FilesRestored(EventBase):
    """The host put the agent's files back to before a prompt (ADR 0050)."""

    type: Literal["files.restored"] = "files.restored"
    before_prompt_id: str
    restored: tuple[str, ...]
    # Left as they are: changed since by someone else.
    left: tuple[str, ...] = ()


class BackgroundChanged(EventBase):
    type: Literal["background.changed"] = "background.changed"
    commands: tuple[BackgroundView, ...]


class StepsChanged(EventBase):
    type: Literal["steps.changed"] = "steps.changed"
    steps: tuple[StepView, ...]


class ToolsLoaded(EventBase):
    type: Literal["tools.loaded"] = "tools.loaded"
    tools: tuple[str, ...]


class PluginsChanged(EventBase):
    type: Literal["plugins.changed"] = "plugins.changed"
    plugins: tuple[PluginView, ...]
    commands: tuple[PluginCommandView, ...]


class CommandInvoked(EventBase):
    type: Literal["command.invoked"] = "command.invoked"
    command: str
    args: str
    invoker_id: str


class CommandReplied(EventBase):
    type: Literal["command.replied"] = "command.replied"
    command: str
    invoker_id: str
    text: str
    ok: bool = True


class ContextUsage(EventBase):
    type: Literal["context.usage"] = "context.usage"
    context: ContextView


class SessionForked(EventBase):
    """The host copied this session into a new one, which `plural -r <room>` continues."""

    type: Literal["session.forked"] = "session.forked"
    room: str
    title: str
    before_prompt_id: str | None = None
    # The host's client goes on in the fork at once.
    switch: bool = False


class SessionSwitch(EventBase):
    """The host's client is asked to leave this session for another one it keeps, by a plugin."""

    type: Literal["session.switch"] = "session.switch"
    room: str
    title: str


class ContextCompacted(EventBase):
    type: Literal["context.compacted"] = "context.compacted"
    run_id: str
    summary: str
    tokens_before: int
    # The first message kept as it is after the summary: "prompt:<id>" or "call:<tool call id>".
    kept_from: str | None = None


class ToolStarted(EventBase):
    type: Literal["tool.started"] = "tool.started"
    run_id: str
    call: ToolCallView


class ToolOutput(TransientEvent):
    type: Literal["tool.output"] = "tool.output"
    call_id: str
    chunk: str


class ToolEnded(EventBase):
    type: Literal["tool.ended"] = "tool.ended"
    run_id: str
    call_id: str
    ok: bool
    output: str
    diff: str | None = None


class ApprovalRequested(EventBase):
    type: Literal["approval.requested"] = "approval.requested"
    approval: ApprovalView


class ApprovalResolved(EventBase):
    type: Literal["approval.resolved"] = "approval.resolved"
    approval_id: str
    decision: ApprovalDecision
    resolved_by: str | None = None
    # Not a refusal: the host wrote to the agent instead, which may ask again.
    put_off: bool = False


class PolicyRuleAdded(EventBase):
    type: Literal["policy.rule_added"] = "policy.rule_added"
    rule: PolicyRuleView


class PolicyRuleRemoved(EventBase):
    type: Literal["policy.rule_removed"] = "policy.rule_removed"
    rule_id: str


class AttachmentAdded(EventBase):
    type: Literal["attachment.added"] = "attachment.added"
    attachment: AttachmentMeta


class SessionWelcome(TransientEvent):
    type: Literal["session.welcome"] = "session.welcome"
    room: str
    token: str
    participant: Participant
    base_policy: tuple[PolicyRuleView, ...] = ()
    agent: str = ""
    # Whether this host can keep commands in a box, so whether the sandbox mode is offered.
    sandbox: bool = False


class SessionSnapshot(TransientEvent):
    type: Literal["session.snapshot"] = "session.snapshot"
    state: SessionState
    streaming: dict[str, str] = Field(default_factory=dict[str, str])
    typing: tuple[str, ...] = ()


class SessionLive(TransientEvent):
    """What the events replayed after `since` leave out: replies being written and who is typing."""

    type: Literal["session.live"] = "session.live"
    streaming: dict[str, str] = Field(default_factory=dict[str, str])
    typing: tuple[str, ...] = ()


class InviteCreated(TransientEvent):
    type: Literal["invite.created"] = "invite.created"
    code: str
    role: Role
    expires_at: datetime | None = None
    link: str
    reusable: bool = False
    client_request_id: str | None = None


class ImportLinkShown(TransientEvent):
    type: Literal["import.link"] = "import.link"
    url: str | None = None


class ErrorRaised(TransientEvent):
    type: Literal["error"] = "error"
    code: ErrorCode
    message: str


class QuestionAsked(EventBase):
    """The agent stopped to ask a person; it goes on once they answer."""

    type: Literal["question.asked"] = "question.asked"
    question: QuestionView


class QuestionAnswered(EventBase):
    """One answer per question, in order; skipped when the person or the run let it go."""

    type: Literal["question.answered"] = "question.answered"
    question_id: str
    answers: tuple[str, ...] = ()
    answered_by: str | None = None
    skipped: bool = False


class HelperChanged(EventBase):
    """A participant lends their agent (helper set) or stops lending it (helper None)."""

    type: Literal["helper.changed"] = "helper.changed"
    participant_id: str
    helper: HelperView | None = None


class DelegationRequested(EventBase):
    type: Literal["delegation.requested"] = "delegation.requested"
    delegation: DelegationView


class DelegationAccepted(EventBase):
    type: Literal["delegation.accepted"] = "delegation.accepted"
    delegation_id: str


class DelegationFinished(EventBase):
    """The task is over. The report itself goes to the agent as the tool's result."""

    type: Literal["delegation.finished"] = "delegation.finished"
    delegation_id: str
    to: str
    outcome: DelegationOutcome
    error: str | None = None


class PeerAsked(EventBase):
    """A teammate's session asks this session's agent; the host and the asker see it."""

    type: Literal["peer.asked"] = "peer.asked"
    request: PeerRequestView


class PeerResolved(EventBase):
    type: Literal["peer.resolved"] = "peer.resolved"
    request_id: str
    participant_id: str
    granted: bool
    decided_by: str | None = None


class PeerAnswered(EventBase):
    """What this session's agent answered, for the session that asked."""

    type: Literal["peer.answered"] = "peer.answered"
    request_id: str
    to: str
    text: str = ""
    error: str | None = None


Event = Annotated[
    ParticipantJoined
    | ParticipantLeft
    | ParticipantSealed
    | ParticipantRoleChanged
    | ParticipantRevoked
    | PromptModeChanged
    | ApproverChanged
    | TrustedChanged
    | HostHandoverOffered
    | HostHandoverAccepted
    | HostHandoverEnded
    | HostHandedOver
    | HostHandoverChunk
    | HostHandoverGrant
    | GuestAgentChanged
    | PermissionModeChanged
    | ChatModeChanged
    | SkillsChanged
    | AgentAnswered
    | SkillsFound
    | TraceFound
    | AgentChanged
    | AdmissionChanged
    | JoinRequested
    | JoinResolved
    | AccessRequested
    | AccessResolved
    | BriefingRequested
    | BriefingResolved
    | BriefingDelivered
    | BriefingSharingChanged
    | BriefingImported
    | JoinPending
    | JoinRefused
    | PromptDequeued
    | ParticipantTyping
    | RelayStatus
    | ParticipantSelected
    | ParticipantCursor
    | BoardOpened
    | BoardStroked
    | BoardMoved
    | AttachmentData
    | PreviewChanged
    | PreviewOpened
    | AppAsked
    | BrowserAsked
    | PluginShown
    | PluginAsked
    | PluginNotified
    | BoardErased
    | BoardCleared
    | ChatPosted
    | ProposalCreated
    | ProposalApproved
    | ProposalRejected
    | PromptAccepted
    | RunStarted
    | RunEnded
    | MessageStarted
    | MessageDelta
    | MessageEnded
    | ContextCompacting
    | SessionForked
    | SessionSwitch
    | ContextCompacted
    | ContextUsage
    | McpChanged
    | StepsChanged
    | FilesRestored
    | BackgroundChanged
    | UsageRecorded
    | AgentsChanged
    | ToolsLoaded
    | PluginsChanged
    | CommandInvoked
    | CommandReplied
    | PluginLineSet
    | PluginContextAdded
    | ToolStarted
    | ToolOutput
    | ToolEnded
    | ApprovalRequested
    | ApprovalResolved
    | QuestionAsked
    | QuestionAnswered
    | HelperChanged
    | DelegationRequested
    | DelegationAccepted
    | DelegationFinished
    | PeerAsked
    | PeerResolved
    | PeerAnswered
    | PolicyRuleAdded
    | PolicyRuleRemoved
    | AttachmentAdded
    | SessionWelcome
    | SessionSnapshot
    | SessionLive
    | InviteCreated
    | ImportLinkShown
    | ErrorRaised,
    Field(discriminator="type"),
]


class EventRecord(Model):
    seq: int
    id: str
    ts: datetime
    actor_id: str | None
    event: Event
