import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from plural.agent.loop.events import AgentEvent
from plural.agent.providers.base import LLMProvider
from plural.host.hub_admission import HubAnswer
from plural.host.transport.base import Connection
from plural.protocol.commands import (
    BoardDraw,
    BoardErase,
    BoardMove,
    BoardOpen,
    BriefingImport,
    BrowserAnswer,
)
from plural.protocol.envelope import Envelope
from plural.protocol.events import AgentAnswered, AppAsked, BrowserAsked, SkillsFound
from plural.protocol.hub import RoomQuestion
from plural.protocol.models import (
    ApprovalView,
    BriefingRequestView,
    DelegationKind,
    DelegationOutcome,
    PreviewView,
    QuestionItem,
    StepView,
)
from plural.protocol.preview import PreviewTarget
from plural.storage.imports import News


@dataclass(frozen=True, slots=True)
class Incoming:
    connection: Connection
    envelope: Envelope


@dataclass(frozen=True, slots=True)
class Disconnected:
    connection: Connection


@dataclass(frozen=True, slots=True)
class DisconnectExpired:
    """A participant stayed offline past the short reconnect grace period."""

    participant_id: str


@dataclass(frozen=True, slots=True)
class AgentOutput:
    run_id: str
    event: AgentEvent


@dataclass(frozen=True, slots=True)
class ApprovalNeeded:
    approval: ApprovalView


@dataclass(frozen=True, slots=True)
class ApprovalExpired:
    approval_id: str


@dataclass(frozen=True, slots=True)
class ApprovalPutOff:
    """The host wrote to the agent instead of answering this card."""

    approval_id: str


@dataclass(frozen=True, slots=True)
class HandoverLapsed:
    """An offer went unanswered, or the host's word to a successor was not taken up in time."""

    participant_id: str


@dataclass(frozen=True, slots=True)
class HostDisplaced:
    """The relay gave this host's room to another host: this one is not the host any more."""


@dataclass(frozen=True, slots=True)
class RelayStateChanged:
    """The relay shut this host out or took it back in: the room is told why."""

    connected: bool
    reason: str | None = None
    retry_in_s: float | None = None


@dataclass(frozen=True, slots=True)
class JoinExpired:
    request_id: str


@dataclass(frozen=True, slots=True)
class TypingExpired:
    participant_id: str


@dataclass(frozen=True, slots=True)
class Reconfigure:
    provider: LLMProvider
    label: str
    context_window: int | None
    secrets: tuple[str, ...]
    reply: "asyncio.Future[None]"
    helper: LLMProvider | None = None
    helper_label: str = ""


@dataclass(frozen=True, slots=True)
class ForeignNews:
    """The agent this session was continued from went on with it (host/follow.py)."""

    news: News
    since: datetime
    # Its file's time of change when it was read.
    changed: int


@dataclass(frozen=True, slots=True)
class McpUpdated:
    pass


@dataclass(frozen=True, slots=True)
class ShellsChanged:
    """The agent left a command in the background, or one there ended."""


@dataclass(frozen=True, slots=True)
class StepsShown:
    """The agent's list of steps, as it stands now."""

    steps: tuple[StepView, ...]


@dataclass(frozen=True, slots=True)
class SkillsUpdated:
    connection: Connection | None = None
    error: str | None = None


@dataclass(frozen=True, slots=True)
class HubSweep:
    """Time to ask the hub again about the people it let in."""


@dataclass(frozen=True, slots=True)
class RenewTokens:
    """Time to give everyone here a fresh token, before the one they hold runs out."""


@dataclass(frozen=True, slots=True)
class HubAnswered:
    asked: frozenset[str]
    answer: HubAnswer


@dataclass(frozen=True, slots=True)
class DevicePairAnswered:
    """The person at the computer answered whether a new device of theirs gets host rights."""

    key: str
    allowed: bool
    # Why nobody could be asked: no dialog here, or another question already open.
    unavailable: str | None = None


@dataclass(frozen=True, slots=True)
class HubQuestion:
    """Plural asks this room's agent for someone in the team's chat (ADR 0033)."""

    question: RoomQuestion


@dataclass(frozen=True, slots=True)
class HubQuestionGone:
    """A question Plural asked is no longer waiting: answered, or Plural stopped waiting."""

    question_id: str


@dataclass(frozen=True, slots=True)
class BriefingReady:
    request: BriefingRequestView
    text: str
    as_of_seq: int
    error: str | None = None


@dataclass(frozen=True, slots=True)
class ChatAccepted:
    """The host accepted what a chat service sent through the import link."""

    command: BriefingImport


@dataclass(frozen=True, slots=True)
class SkillsReply:
    connection: Connection
    event: SkillsFound | None = None
    error: str | None = None


@dataclass(frozen=True, slots=True)
class AsideReply:
    connection: Connection
    event: AgentAnswered


@dataclass(frozen=True, slots=True)
class BoardRequest:
    """A board change by the agent, applied by the actor like a participant's."""

    command: BoardOpen | BoardDraw | BoardMove | BoardErase
    reply: "asyncio.Future[str]"


@dataclass(frozen=True, slots=True)
class PreviewRequest:
    """The agent points the shared preview at a server or a site; the reply is the new preview."""

    target: PreviewTarget
    title: str | None
    reply: "asyncio.Future[PreviewView]"


@dataclass(frozen=True, slots=True)
class AppRequest:
    """The agent asks the host's app to open a part of itself; the reply is whether one is there."""

    event: AppAsked
    reply: "asyncio.Future[bool]"


@dataclass(frozen=True, slots=True)
class BrowserRequest:
    """The agent works in a page of the host's app; the reply is what the app answers, or None when
    no app here has a browser."""

    event: BrowserAsked
    reply: "asyncio.Future[BrowserAnswer | None]"


@dataclass(frozen=True, slots=True)
class PluginReply:
    command: str
    invoker_id: str
    text: str
    ok: bool = True


@dataclass(frozen=True, slots=True)
class PluginPrompt:
    command: str
    invoker_id: str
    text: str
    follow_up: bool = False
    display: str | None = None
    # Sent by a run_end hook: the run it starts does not fire run_end hooks again.
    from_hook: bool = False


@dataclass(frozen=True, slots=True)
class PluginLineUpdate:
    plugin: str
    text: str


@dataclass(frozen=True, slots=True)
class WindowLearned:
    """The provider said how much its model takes in: the room is shown it."""


@dataclass(frozen=True, slots=True)
class IdleCompactionDue:
    """The room has been quiet for most of the prompt cache's life."""


@dataclass(frozen=True, slots=True)
class PluginLineFlush:
    plugin: str


@dataclass(frozen=True, slots=True)
class PluginQuestion:
    """A plugin waits for `answer` from `invoker_id`; None means closed, timed out or gone."""

    command: str
    invoker_id: str
    kind: str
    title: str
    options: tuple[str, ...]
    default: str
    answer: "asyncio.Future[str | None]"


@dataclass(frozen=True, slots=True)
class PluginNotify:
    command: str
    invoker_id: str
    text: str


@dataclass(frozen=True, slots=True)
class PluginShow:
    command: str
    invoker_id: str
    title: str
    text: str


@dataclass(frozen=True, slots=True)
class QuestionNeeded:
    """The agent asks a person, or the whole room; `reply` gets the answers and who gave them,
    or None if they skipped."""

    items: tuple[QuestionItem, ...]
    asked_of: str
    reply: "asyncio.Future[Answers | None]"
    everyone: bool = False


@dataclass(frozen=True, slots=True)
class Answers:
    """One answer per question, and the person who gave them: a guest picks their own name, so
    whether it was the host is said apart from it."""

    texts: tuple[str, ...]
    by: str
    host: bool


@dataclass(frozen=True, slots=True)
class DelegationNeeded:
    """The agent hands a task to a teammate's agent, or asks it a question; `reply` gets how it
    ended."""

    participant_id: str
    task: str
    kind: DelegationKind
    emit: Callable[[str], None]
    reply: "asyncio.Future[DelegationResult]"


@dataclass(frozen=True, slots=True)
class DelegationResult:
    outcome: DelegationOutcome
    report: str | None
    error: str | None


@dataclass(frozen=True, slots=True)
class PeopleDropped:
    """The tool stopped waiting (the run was stopped, or it gave up): close what it opened."""

    reply: "asyncio.Future[object]"
    reason: str


InboxMessage = (
    Incoming
    | Disconnected
    | DisconnectExpired
    | AgentOutput
    | ApprovalNeeded
    | ApprovalExpired
    | ApprovalPutOff
    | HandoverLapsed
    | HostDisplaced
    | RelayStateChanged
    | TypingExpired
    | JoinExpired
    | Reconfigure
    | ForeignNews
    | SkillsUpdated
    | McpUpdated
    | StepsShown
    | ShellsChanged
    | BriefingReady
    | ChatAccepted
    | HubSweep
    | RenewTokens
    | HubAnswered
    | DevicePairAnswered
    | HubQuestion
    | HubQuestionGone
    | SkillsReply
    | AsideReply
    | BoardRequest
    | AppRequest
    | BrowserRequest
    | PreviewRequest
    | PluginReply
    | PluginPrompt
    | PluginShow
    | PluginQuestion
    | PluginNotify
    | PluginLineUpdate
    | PluginLineFlush
    | IdleCompactionDue
    | WindowLearned
    | QuestionNeeded
    | DelegationNeeded
    | PeopleDropped
)


@dataclass(frozen=True, slots=True)
class _Queued:
    message: InboxMessage
    external: bool = False


class Inbox:
    def __init__(self, *, external_limit: int = 1024) -> None:
        self._queue: asyncio.Queue[_Queued] = asyncio.Queue()
        self._external = asyncio.BoundedSemaphore(external_limit)

    def put(self, message: InboxMessage) -> None:
        self._queue.put_nowait(_Queued(message))

    async def put_external(self, message: Incoming | Disconnected) -> None:
        await self._external.acquire()
        self._queue.put_nowait(_Queued(message, external=True))

    async def get(self) -> InboxMessage:
        queued = await self._queue.get()
        if queued.external:
            self._external.release()
        return queued.message
