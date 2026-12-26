import asyncio
import re
from collections import deque
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Sequence
from contextlib import aclosing
from dataclasses import dataclass, field, replace

import structlog

from plural.agent.context.briefing import BRIEFING_TAG
from plural.agent.context.compaction import (
    IN_PLACE_PROMPT,
    SUMMARY_SYSTEM,
    CompactionFailed,
    compacted,
    cut,
    summary_request,
    with_files,
)
from plural.agent.context.context import ContextBuilder, system_text
from plural.agent.context.meter import Sections, context_parts, estimate_tokens, head_tokens
from plural.agent.context.telemetry import RequestDump, hit_rate
from plural.agent.context.trimming import trimmed
from plural.agent.loop.events import (
    AgentEvent,
    Compacted,
    Compacting,
    ContextFill,
    Delivered,
    MessageDelta,
    MessageEnd,
    MessageStart,
    RunEnd,
    Spend,
    ToolEnd,
    ToolsLoaded,
)
from plural.agent.loop.gate import PolicyGate
from plural.agent.loop.hooks import LoopHooks, NoHooks
from plural.agent.loop.messages import (
    CHAT_SOURCE,
    HARNESS_SOURCE,
    PLUGIN_SOURCE,
    AssistantTurn,
    Message,
    NotesTurn,
    SummaryTurn,
    ToolResultTurn,
    UserTurn,
    kept_from,
    settled,
    to_llm,
)
from plural.agent.loop.models import Models
from plural.agent.loop.repeats import CIRCLING, Repeats
from plural.agent.loop.tool_runner import ToolRunner
from plural.agent.prompts import prompt, tag
from plural.agent.providers.base import (
    ContextOverflow,
    LlmMessage,
    LLMProvider,
    LlmRequest,
    NativeContent,
    NativeReady,
    ProviderActivity,
    ProviderError,
    Stop,
    StopReason,
    TextDelta,
    ThinkingDelta,
    ToolCallReady,
    ToolCallRequest,
    ToolSchema,
    UsageReport,
)
from plural.agent.providers.resilient import ResilientProvider
from plural.agent.tools.base import ToolCtx, ToolResult
from plural.agent.tools.extra.steps import STEPS
from plural.agent.tools.registry import ToolRegistry
from plural.agent.tracing import INPUT_CHARS, OUTPUT_CHARS, Span, Tracer, clip
from plural.core.ports import IdGenerator
from plural.core.provenance import is_guest_originated, merge
from plural.protocol.models import (
    ContextPart,
    ContextPartKind,
    Origin,
    Provenance,
    Role,
    RunEndReason,
    SpanKind,
    SpanStatus,
    Usage,
)

log = structlog.get_logger(__name__)


# How often in a row a run reminds the model that it stopped at a promise; a turn with tool
# calls starts the count again, so a model that keeps going is never cut off by an old count.
MAX_NUDGES = 2
REPEATED = "the same tool calls kept giving the same results"
NUDGE = (
    "Your last answer had no tool calls, so nothing ran: saying a call was made does not make "
    "it. Put each call you need in tool_calls now, with its name and args. If the work is "
    "already done, give your final answer with no tool calls."
)
CUT_SHORT = (
    "Your last answer was cut off at the output limit. Go on from where it stopped, without "
    "repeating what you wrote."
)
# How a session is named after its first prompt.
TITLE_SYSTEM = prompt("title")
# What a run out of turns is asked for, so that it ends on words and not between two calls.
WRAP_UP = (
    "This run has used all the steps it is allowed, so no more tool calls will run. Give your "
    "final answer now, with no tool calls: what you did, what you found, what is left to do, "
    "and what the next step would be. Do not say a thing is done or works unless a result "
    "above shows it."
)
OUT_OF_TURNS = "Not executed: the run is out of steps"
# How many rounds of tool calls a list with steps left may go without a change before the model is
# reminded of it, and again after as many more.
STEPS_EVERY = 8
STEPS_STALE = (
    "The people in the room follow your list of steps, and it has not changed for a while. If it "
    "is behind, send the whole list with `steps` beside your next call; if it is right, go on."
)
# What a run that answered with steps left is asked, so that the list says what was done.
STEPS_CLOSE = (
    "Your answer has reached the people in the room, but the list of steps they see still has "
    "some left. Send the whole list once more with `steps`: done for each step that the "
    "conversation above shows was done, the others as they are. Your answer is given, so a step "
    "that was only to answer is done. Call nothing else and write nothing; if the list is right "
    "as it stands, reply OK."
)
CALLED_AWAY = (
    "Not executed: somebody wrote to you while the command before it ran. Answer them first; make "
    "this call again if it is still needed."
)
RUN_OVER = "Not executed: the run is over"
# The answer is there already, so whoever asked does not wait long for the list to follow.
STEPS_CLOSE_S = 60.0
# A short reply that ends on what the model is about to do: "I'll read pages.py next."
_PROMISE = re.compile(
    r"(?:^|[.!?:\n]\s*)(?:(?:Now )?I['’]ll(?! wait\b)|I will(?! wait\b)|I am going to|"
    r"I['’]m going to|Let me(?! know\b)|Next,? I)\b",
    re.IGNORECASE,
)
# The same in Russian, the language many rooms are in: "Сейчас посмотрю pages.py." The verbs are
# named, because "Теперь команду можно запускать" reports and promises nothing.
_PROMISE_RU = re.compile(
    r"(?:^|[.!?:\n]\s*)(?:"
    r"(?:(?:Сейчас|Теперь|Далее|Дальше|Сначала|Затем|Потом)\s+)?(?:я\s+)?(?:сейчас\s+)?"
    r"(?:прочитаю|посмотрю|проверю|запущу|изучу|открою|найду|поищу|исправлю|добавлю|обновлю|"
    r"напишу|создам|сделаю|начну|разберусь|выполню|гляну|перейду|займусь|попробую|внесу|изменю|"
    r"удалю|приступаю|приступлю)"
    r"|Давайте\s+я|Я\s+собираюсь)\b",
    re.IGNORECASE,
)
# Waiting for a command or a tool, which ends with the reply. Waiting for a person ("Жду от Андрея
# ответ") is a right way to end one.
_WAITS = re.compile(
    r"(?:^|[.!?:\n]\s*)(?:"
    r"(?:I['’]m waiting|I am waiting|I['’]ll wait|I will wait)\b[^.!?\n]*"
    r"\b(?:results?|output|commands?|tools?|tests?|builds?|downloads?|finish\w*|complet\w*)"
    r"|(?:Я\s+)?(?:жду|подожду)\b[^.!?\n]*"
    r"\b(?:результат|вывод|команд|инструмент|тест|сборк|загрузк|скачиван|заверш|окончан|выполнен)"
    r"\w*)\b",
    re.IGNORECASE,
)
# A provider's error that names an attached picture or PDF: "Could not process image",
# "messages.0.content.1.document.source". Whole words, so "documentation" is not one.
_MEDIA = re.compile(r"\b(?:images?|image_url|pdfs?|documents?)\b", re.IGNORECASE)


def _about_media(reason: str) -> bool:
    """Whether a provider's error is about an attached picture or PDF."""
    return _MEDIA.search(reason) is not None


# A reply longer than this is a report, whatever it says comes next.
REPORT_CHARS = 600
# Said beside a finished list, a text longer than this is the answer; a word on what came out of a
# part is shorter.
ANSWER_CHARS = 300


def promises(text: str) -> bool:
    """A reply that announces work instead of reporting it. A long reply is a report even when
    it says what comes next, so only short ones count."""
    reply = text.strip()
    if not 0 < len(reply) <= REPORT_CHARS:
        return False
    tail = reply[-300:]
    return any(pattern.search(tail) for pattern in (_PROMISE, _PROMISE_RU, _WAITS))


class BriefingFailed(Exception):
    pass


ASIDE = f"\n\n{prompt('aside')}"


SHARED = Provenance(initiator_id="shared-context", initiator_role=Role.VIEWER, origin=Origin.DIRECT)


@dataclass(frozen=True, slots=True)
class LoopLimits:
    # Model calls in one run. A model that calls tools one at a time, as Codex does, needs one
    # call per tool: a change across 40 files is 40 calls and more.
    max_turns: int = 150
    repeat_limit: int = 3
    tool_timeout_s: float = 600.0
    first_token_timeout_s: float = 120.0
    idle_timeout_s: float = 60.0
    # None until the provider says how much its model takes; set it to hold a window fixed.
    context_window: int | None = None
    # Room left for the reply: the conversation is summarized once it leaves less than this.
    compact_reserve: int = 16_384
    # Summarized at this size even when the window holds far more: every model call reads the
    # whole conversation again, so a large window filled to its end costs the most per step.
    compact_at: int = 400_000
    # The newest part of the conversation a compaction keeps as it is, in estimated tokens.
    keep_recent: int = 48_000
    retries: int = 3
    retry_delay_s: float = 2.0


@dataclass(slots=True)
class _Turn:
    message_id: str
    text: list[str] = field(default_factory=list[str])
    thinking: list[str] = field(default_factory=list[str])
    calls: list[ToolCallRequest] = field(default_factory=list[ToolCallRequest])
    native: NativeContent | None = None
    stop: StopReason = "end_turn"

    def assistant(self) -> AssistantTurn:
        return AssistantTurn(
            text="".join(self.text), tool_calls=tuple(self.calls), native=self.native
        )


# The window assumed for a provider that does not say what its model takes.
FALLBACK_WINDOW = 128_000


def _nothing_ended(_: Provenance) -> str:
    return ""


class AgentLoop:
    def __init__(
        self,
        *,
        provider: LLMProvider,
        tools: ToolRegistry,
        gate: PolicyGate,
        context: ContextBuilder,
        tool_ctx: ToolCtx,
        ids: IdGenerator,
        limits: LoopLimits | None = None,
        helper: LLMProvider | None = None,
        dump: RequestDump | None = None,
        tracer: Tracer | None = None,
        span: Span | None = None,
        role: str = "main",
        hooks: LoopHooks | None = None,
        still_open: Callable[[], str] | None = None,
        steps_left: Callable[[], str] | None = None,
        ended_behind: Callable[[Provenance], str] | None = None,
    ) -> None:
        self._tools = tools
        # What a summary must not lose, whatever it says: steps left, commands that still run.
        self._still_open = still_open or str
        # The list of steps as the room sees it, while one of them is left.
        self._steps_left = steps_left or str
        # What ended in the background since, for a run with these limits, told once.
        self._ended_behind = ended_behind or _nothing_ended
        self._gate = gate
        self._hooks = hooks or NoHooks()
        self._context = context
        self._tool_ctx = tool_ctx
        self._ids = ids
        self._limits = limits or LoopLimits()
        self._models = Models(provider, helper, wrap=self._resilient, dump=dump, main_role=role)
        self._tracer = tracer or Tracer()
        # A sub-agent's loop works under the span of the call that started it.
        self._under = span
        self._prompt: tuple[Sections, tuple[ToolSchema, ...]] | None = None
        self._conversation: list[Message] = []
        self._notes: list[NotesTurn] = []
        self._shared = False
        self._steer: deque[UserTurn] = deque()
        self._follow_up: deque[UserTurn] = deque()
        self._usage = Usage()
        # The prompt size the provider last reported, and how many messages that prompt held.
        self._context_tokens = 0
        self._measured = 0
        # The share of the latest request read from the provider's cache.
        self._hit: float | None = None
        self._window = self._limits.context_window
        # Whether somebody said so: the host's settings or the provider. Otherwise it is assumed.
        self._window_known = self._window is not None
        self._learning: asyncio.Task[bool] | None = None
        self._compact_requested = False
        self._compacting = False
        self._compaction_failed = False
        self._verify_compaction = False
        self._runner = ToolRunner(
            tools=tools,
            gate=gate,
            tool_ctx=tool_ctx,
            timeout_s=self._limits.tool_timeout_s,
            hooks=hooks,
        )
        # The registry's revision the run's tool list was taken at.
        self._revision = tools.revision

    def spend(self, role: str, who: str, usage: Usage, *, uses: int = 0) -> None:
        self._models.spend(role, who, usage, uses=uses)

    def take_spending(self) -> tuple[Spend, ...]:
        return self._models.take_spending()

    def lend(self, provider: LLMProvider) -> None:
        self._models.lend(provider)

    def give_back(self, provider: LLMProvider) -> None:
        self._models.give_back(provider)

    @property
    def provider(self) -> LLMProvider:
        return self._models.main.inner

    @property
    def helper(self) -> LLMProvider | None:
        return self._models.helper.inner if self._models.helper is not None else None

    @property
    def dump(self) -> RequestDump | None:
        return self._models.dump

    @property
    def limits(self) -> LoopLimits:
        return self._limits

    @property
    def usage(self) -> Usage:
        return self._usage

    @property
    def conversation(self) -> Sequence[Message]:
        return tuple(self._conversation)

    def steer(self, turn: UserTurn) -> None:
        self._steer.append(turn)
        self._runner.wanted.set()
        if not is_guest_originated(turn.provenance) and not turn.unasked:
            self._runner.called.set()

    def follow_up(self, turn: UserTurn) -> None:
        self._follow_up.append(turn)

    def swap_provider(
        self,
        provider: LLMProvider,
        *,
        context_window: int | None = None,
        helper: LLMProvider | None = None,
    ) -> None:
        self._models.swap(provider, helper)
        self._limits = replace(self._limits, context_window=context_window)
        self._window = context_window
        self._window_known = context_window is not None
        self._conversation = [
            message.model_copy(update={"native": None})
            if isinstance(message, AssistantTurn) and message.native is not None
            else message
            for message in self._conversation
        ]
        self._context_tokens = 0
        self._measured = 0
        self._compaction_failed = False

    async def close(self) -> None:
        if self._learning is not None:
            self._learning.cancel()
        await self._models.close()

    @property
    def sees_images(self) -> bool:
        """Whether the main model is shown the pictures attached to a prompt."""
        return bool(getattr(self._models.main.inner, "supports_images", True))

    @property
    def sees_documents(self) -> bool:
        """Whether the main model reads the PDFs attached to a prompt itself."""
        return getattr(self._models.main.inner, "supports_documents", False) is True

    @property
    def image_limit(self) -> int | None:
        """How much base64 image data one prompt to the main model can carry, if limited."""
        limit = getattr(self._models.main.inner, "image_limit", None)
        return limit if isinstance(limit, int) else None

    def request_compaction(self) -> None:
        # One that is being made now is what they asked for.
        if not self._compacting:
            self._compact_requested = True

    @property
    def cache_ttl_s(self) -> float | None:
        """How long the main model's provider keeps the conversation cached, if it says."""
        ttl = getattr(self._models.main.inner, "cache_ttl_s", None)
        return ttl if isinstance(ttl, (int, float)) and ttl > 0 else None

    def fill(self) -> ContextFill:
        window = self._window or self._assumed_window()
        tokens = self._tokens()
        return ContextFill(
            tokens,
            window,
            self._threshold_of(window) / window,
            self._parts(tokens),
            self._hit,
            window_known=self._window_known,
        )

    @property
    def can_compact(self) -> bool:
        return len(self._conversation) >= 2

    async def compact(
        self, *, cancel: asyncio.Event, reason: str = "manual"
    ) -> AsyncIterator[AgentEvent]:
        """Summarize the conversation now, outside a prompt, so everyone sees it happen."""
        self._usage = Usage()
        span = self._begin("compact", "")
        yield Compacting(self._tokens())
        try:
            yield await self._compact(None, cancel, reason=reason)
        except CompactionFailed as error:
            if cancel.is_set():
                self._end(span, RunEndReason.ABORTED, "")
                yield RunEnd(RunEndReason.ABORTED, self._usage)
                return
            self._end(span, RunEndReason.ERROR, str(error))
            yield RunEnd(RunEndReason.ERROR, self._usage, f"compaction failed: {error}")
            return
        yield self.fill()
        reason = RunEndReason.ABORTED if cancel.is_set() else RunEndReason.STOP
        self._end(span, reason, "")
        yield RunEnd(reason, self._usage)

    @property
    def tracer(self) -> Tracer:
        return self._tracer

    def _begin(self, name: str, detail: str) -> Span:
        """Open the run's span, the one its model and tool calls go under."""
        span = self._under or self._tracer.start(SpanKind.RUN, name, detail=detail)
        self._models.span = span
        self._runner.span = span
        return span

    def _end(self, span: Span, reason: RunEndReason | None, error: str | None) -> None:
        self._models.span = None
        self._runner.span = None
        if span is self._under:
            return
        status = (
            SpanStatus.OK
            if reason is RunEndReason.STOP
            else SpanStatus.CANCELLED
            if reason is RunEndReason.ABORTED or reason is None
            else SpanStatus.ERROR
        )
        span.end(status, error=(error or "")[:300])
        self._tracer.settle()

    def mark_shared(self) -> None:
        self._shared = True

    def add_notes(self, turn: NotesTurn) -> None:
        self._notes.append(turn)
        self._shared = True

    def add_context(self, turn: NotesTurn) -> bool:
        """Notes from the host's own plugins: unlike a briefing, they do not mark the run shared.

        A note that repeats the plugin's latest one in the conversation is left out, so a hook
        that says the same each run does not pile up copies. False when it was left out.
        """
        latest = next(
            (
                message
                for message in reversed([*self._conversation, *self._notes])
                if isinstance(message, NotesTurn) and message.source == turn.source
            ),
            None,
        )
        if latest is not None and latest.text == turn.text:
            return False
        self._notes.append(turn)
        return True

    def tell(self, turn: NotesTurn) -> None:
        """What the host itself did, before the next prompt; said again when it is done again."""
        self._notes.append(turn)

    def load_tools(self, names: Sequence[str]) -> None:
        """Declare deferred tools loaded in an earlier session, before the next run."""
        self._tools.load(names)

    def restore(self, conversation: Sequence[Message]) -> None:
        self._conversation = list(conversation)
        self._shared = any(
            isinstance(message, NotesTurn)
            and not message.source.startswith(PLUGIN_SOURCE)
            and message.source not in {CHAT_SOURCE, HARNESS_SOURCE}
            for message in conversation
        )
        self._context_tokens = 0
        self._measured = 0

    def cancel_pending(self, prompt_id: str) -> bool:
        for queue in (self._steer, self._follow_up):
            for turn in queue:
                if turn.id == prompt_id:
                    queue.remove(turn)
                    if not self._steer:
                        self._runner.nobody_waits()
                    return True
        return False

    def drain_pending(self) -> list[UserTurn]:
        pending = [*self._steer, *self._follow_up]
        self._steer.clear()
        self._runner.nobody_waits()
        self._follow_up.clear()
        return pending

    async def run(self, prompt: UserTurn, *, cancel: asyncio.Event) -> AsyncIterator[AgentEvent]:
        """One run: model turns and their tool calls, until the model stops or a limit ends it."""
        span = self._begin("run", " ".join((prompt.shown or prompt.text).split())[:200])
        if span is not self._under:
            span.set(input=clip(prompt.text, INPUT_CHARS))
        ending: RunEnd | None = None
        try:
            async for event in self._run(prompt, cancel):
                if isinstance(event, MessageEnd) and event.text.strip() and span is not self._under:
                    span.set(output=clip(event.text, OUTPUT_CHARS))
                if isinstance(event, RunEnd):
                    # Closed before the event goes out, so whoever sees the run end sees it whole.
                    ending = event
                    self._end(span, event.reason, event.error)
                yield event
        finally:
            if ending is None:
                self._end(span, None, None)

    async def _run(self, prompt: UserTurn, cancel: asyncio.Event) -> AsyncIterator[AgentEvent]:
        provenance = merge(prompt.provenance, SHARED) if self._shared else prompt.provenance
        self._conversation.extend(self._notes)
        self._notes.clear()
        self._append_prompt(prompt)
        self._runner.prompt_id = prompt.id
        self._usage = Usage()
        self.spend("main", "", Usage(), uses=1)
        self._gate.begin_run()
        self._prompt = (self._sections(provenance), self._tools.schemas())
        self._revision = self._tools.revision
        self._compaction_failed = False
        self._verify_compaction = False
        recovering = False
        answered = False
        # A run nobody asked for may end without a word.
        unasked = prompt.unasked
        nudges = 0
        # Rounds of tool calls since the list of steps was sent; None before the first round.
        since_steps: int | None = None
        listed = self._steps_left()
        # A command this run left in the background wakes the agent, so it may end on "I'll go on
        # when it is done".
        left_running = False
        # Known before the first call, a long conversation is summarized before it is sent to a
        # model it does not fit.
        await self._window_by_now()
        repeats = Repeats(self._limits.repeat_limit)
        try:
            for _ in range(self._limits.max_turns):
                if self._should_compact():
                    async for event in self._compact_when_due(prompt, cancel):
                        yield event
                    if cancel.is_set():
                        yield RunEnd(RunEndReason.ABORTED, self._usage)
                        return
                turn = _Turn(self._ids.new("m_"))
                yield MessageStart(turn.message_id)
                try:
                    async for event in self._model_turn(turn, cancel):
                        yield event
                except ContextOverflow as error:
                    yield MessageEnd(turn.message_id, "", "")
                    if recovering:
                        # A summary keeps the newest part, and a PDF there may alone be too much.
                        if self._drop_images(str(error)):
                            continue
                        yield RunEnd(RunEndReason.ERROR, self._usage, str(error))
                        return
                    recovering = True
                    yield Compacting(self._tokens())
                    try:
                        yield await self._compact(prompt, cancel, "overflow")
                        yield self.fill()
                    except CompactionFailed as failure:
                        if cancel.is_set():
                            yield RunEnd(RunEndReason.ABORTED, self._usage)
                            return
                        if self._drop_images(str(error)):
                            continue
                        yield RunEnd(RunEndReason.ERROR, self._usage, f"context is full: {failure}")
                        return
                    continue
                except ProviderError as error:
                    yield MessageEnd(turn.message_id, "".join(turn.text), "".join(turn.thinking))
                    reason = str(error)
                    if _about_media(reason) and self._drop_images(reason):
                        continue
                    yield RunEnd(RunEndReason.ERROR, self._usage, reason)
                    return
                recovering = False
                if await self._window_by_now():
                    yield self.fill()
                self._window = self._window or self._assumed_window()
                assistant = turn.assistant()
                answered = answered or bool(assistant.text.strip() or assistant.tool_calls)
                if assistant.text or assistant.tool_calls or not cancel.is_set():
                    self._conversation.append(assistant)
                yield MessageEnd(turn.message_id, assistant.text, "".join(turn.thinking))
                if cancel.is_set():
                    yield RunEnd(RunEndReason.ABORTED, self._usage)
                    return
                if turn.stop in _UNFINISHED:
                    for call in assistant.tool_calls:
                        start, end = self._runner.skip(call, _UNFINISHED[turn.stop])
                        self._answer(call, end.result)
                        yield start
                        yield end
                    if turn.stop == "refusal":
                        yield RunEnd(RunEndReason.ERROR, self._usage, "model declined the request")
                        return
                    if limit := self._gate.turn_limit(usage=self._usage, provenance=provenance):
                        yield RunEnd(RunEndReason.LIMIT, self._usage, limit)
                        return
                    if not assistant.tool_calls:
                        # A model asked again must have something to answer: some refuse a request
                        # that ends with their own words.
                        self._conversation.append(NotesTurn(source=HARNESS_SOURCE, text=CUT_SHORT))
                    continue
                ended: list[ToolResult] = []
                circling: list[bool] = []
                async for event in self._run_tools(
                    assistant.tool_calls, provenance, cancel, repeats, circling
                ):
                    if isinstance(event, ToolEnd):
                        ended.append(event.result)
                    yield event
                    if isinstance(event, RunEnd):
                        return
                if circling:
                    # Said once, after the results it is about, and the run goes on: a model
                    # told that it is circling usually finds another way.
                    log.info("agent.circling", calls=[c.name for c in assistant.tool_calls])
                    self._conversation.append(NotesTurn(source=HARNESS_SOURCE, text=CIRCLING))
                if fresh := self._declare_loaded_tools():
                    yield ToolsLoaded(fresh)
                left_running = left_running or any(result.background for result in ended)
                if ended:
                    # Code can send the list too, so a list that changed counts as sent.
                    left = self._steps_left()
                    sent = left != listed or any(c.name == STEPS for c in assistant.tool_calls)
                    since_steps, listed = 0 if sent else (since_steps or 0) + 1, left
                    if left and since_steps and since_steps % STEPS_EVERY == 0:
                        note = NotesTurn(source=HARNESS_SOURCE, text=f"{STEPS_STALE}\n\n{left}")
                        self._conversation.append(note)
                # Tools that all ask to terminate hand the turn back without another model call.
                has_tool_calls = bool(ended) and not all(result.terminate for result in ended)
                if (
                    has_tool_calls
                    and all(call.name == STEPS for call in assistant.tool_calls)
                    and not any(result.is_error for result in ended)
                    and not self._steps_left()
                    and len(assistant.text.strip()) > ANSWER_CHARS
                ):
                    # The answer came beside the finished list. Asked once more, the model would
                    # only say it again in short, and that would stand as its answer.
                    has_tool_calls = False
                if has_tool_calls:
                    nudges = 0
                    # Told now, it goes into this answer; told after it, it would bring a second.
                    if behind := self._ended_behind(provenance):
                        self._conversation.append(NotesTurn(source=HARNESS_SOURCE, text=behind))
                if (has_tool_calls or self._steer or self._follow_up) and (
                    limit := self._gate.turn_limit(usage=self._usage, provenance=provenance)
                ):
                    yield RunEnd(RunEndReason.LIMIT, self._usage, limit)
                    return
                queued = self._next_input(has_tool_calls=has_tool_calls)
                if (
                    not has_tool_calls
                    and not queued
                    and not left_running
                    and nudges < MAX_NUDGES
                    and promises(assistant.text)
                ):
                    # The model said what it would do and called nothing: a small model behind a
                    # JSON answer does this, thinking the tools run on their own. One reminder
                    # instead of ending the run on a promise.
                    nudges += 1
                    log.info("agent.nudged", text=assistant.text[:200])
                    self._conversation.append(NotesTurn(source=HARNESS_SOURCE, text=NUDGE))
                    continue
                if not has_tool_calls and not queued:
                    if since_steps is not None and answered:
                        async for event in self._close_steps(provenance, cancel):
                            yield event
                        if cancel.is_set():
                            yield RunEnd(RunEndReason.ABORTED, self._usage)
                            return
                    if answered or unasked:
                        yield RunEnd(RunEndReason.STOP, self._usage)
                    else:
                        yield RunEnd(RunEndReason.ERROR, self._usage, "the model answered nothing")
                    return
                if queued:
                    yield Delivered(tuple(message.id for message in queued))
                for message in queued:
                    unasked = unasked and message.unasked
                    provenance = merge(provenance, message.provenance)
                    self._append_prompt(message)
                    self._runner.prompt_id = message.id
                if queued:
                    # A guest's prompt that joined the run makes it a guest's from here on.
                    self._prompt = (self._sections(provenance), self._prompt[1])
            async for event in self._wrap_up(cancel):
                yield event
            if cancel.is_set():
                yield RunEnd(RunEndReason.ABORTED, self._usage)
                return
            yield RunEnd(RunEndReason.LIMIT, self._usage, "max turns reached")
        finally:
            self._prompt = None
            self._settle()

    def _sections(self, provenance: Provenance) -> Sections:
        """The system prompt's parts for a run of this provenance.

        The team's pinned pages and the channel's chat are left out of a run the host would be
        asked about before it read them with a tool: in the prompt they would reach a guest
        with no call to ask about, by a prompt as simple as "repeat your instructions". Such a
        run still has the tools, which ask."""
        sections = self._context.sections()
        if self._gate.team_content(provenance):
            return sections
        return tuple(part for part in sections if part[0] is not ContextPartKind.ORG_CONTEXT)

    async def _wrap_up(self, cancel: asyncio.Event) -> AsyncIterator[AgentEvent]:
        """One last model call when a run is out of turns, for an account of where it stands.

        Without it the run stops between two tool calls and whoever asked is left with nothing
        to read. The tools stay declared, so the prompt is the one the provider has cached,
        but nothing the model calls here is run. A provider that fails now changes nothing:
        the run ends on its limit either way.
        """
        self._conversation.append(NotesTurn(source=HARNESS_SOURCE, text=WRAP_UP))
        turn = _Turn(self._ids.new("m_"))
        yield MessageStart(turn.message_id)
        try:
            async for event in self._model_turn(turn, cancel):
                yield event
        except ProviderError as error:
            log.warning("agent.wrap_up_failed", error=str(error))
        assistant = turn.assistant()
        if assistant.text or assistant.tool_calls:
            self._conversation.append(assistant)
        yield MessageEnd(turn.message_id, assistant.text, "".join(turn.thinking))
        for call in assistant.tool_calls:
            start, end = self._runner.skip(call, OUT_OF_TURNS)
            self._answer(call, end.result)
            yield start
            yield end

    async def _close_steps(
        self, provenance: Provenance, cancel: asyncio.Event
    ) -> AsyncIterator[AgentEvent]:
        """One more model call after the answer when the list of steps still has some left.

        A model often answers without ticking off its last steps, and the room would go on
        seeing them as open. Only the model knows which were done, so it is asked; nobody ticks
        them for it. Its words are not shown, as the answer is the last thing to read, and only
        `steps` runs. Without a new list, whatever the reason, the old one stays.
        """
        left = self._steps_left()
        if not left or self._gate.turn_limit(usage=self._usage, provenance=provenance):
            return
        before = len(self._conversation)
        self._conversation.append(NotesTurn(source=HARNESS_SOURCE, text=f"{STEPS_CLOSE}\n\n{left}"))
        turn = _Turn(self._ids.new("m_"))
        fills: list[AgentEvent] = []
        finished = False
        try:
            async with asyncio.timeout(STEPS_CLOSE_S):
                async with aclosing(self._model_turn(turn, cancel)) as events:
                    async for event in events:
                        if isinstance(event, ContextFill):
                            fills.append(event)
            finished = not cancel.is_set() and turn.stop not in _UNFINISHED
        except (ProviderError, TimeoutError) as error:
            log.warning("agent.close_steps_failed", error=str(error) or "timed out")
        for fill in fills:
            yield fill
        assistant = turn.assistant()
        if not finished or all(call.name != STEPS for call in assistant.tool_calls):
            # Nothing came of it, so the conversation ends on the answer, as the room's does.
            del self._conversation[before:]
            self._measured = min(self._measured, before)
            return
        self._conversation.append(assistant)
        for call in assistant.tool_calls:
            if call.name == STEPS:
                async for event in self._runner.run_group((call,), provenance, cancel):
                    if isinstance(event, ToolEnd):
                        self._answer(call, event.result)
                    yield event
            else:
                # Not shown: under a finished answer it would read as something that failed.
                self._answer(call, self._runner.skip(call, RUN_OVER)[1].result)

    def _append_prompt(self, prompt: UserTurn) -> None:
        """A prompt, after the room's chat it came with, as its own note."""
        if prompt.chat:
            self._conversation.append(NotesTurn(source=CHAT_SOURCE, text=prompt.chat))
            prompt = prompt.model_copy(update={"chat": ""})
        self._conversation.append(prompt)

    async def _compact_when_due(
        self, prompt: UserTurn, cancel: asyncio.Event
    ) -> AsyncIterator[AgentEvent]:
        """Summarize before the next model call; a failure is logged and the run goes on."""
        reason = "requested" if self._compact_requested else "threshold"
        yield Compacting(self._tokens())
        try:
            yield await self._compact(prompt, cancel, reason)
            yield self.fill()
        except CompactionFailed as error:
            self._compaction_failed = True
            log.warning("agent.compaction_failed", error=str(error))

    async def _model_turn(self, turn: _Turn, cancel: asyncio.Event) -> AsyncGenerator[AgentEvent]:
        """One model call: its text and thinking go out as deltas, the rest is kept in `turn`."""
        measured = len(self._conversation)
        request = await self._hooks.request(self._request())
        async for event in self._models.stream(request, cancel):
            match event:
                case TextDelta(text=text):
                    turn.text.append(text)
                    yield MessageDelta(turn.message_id, text, thinking=False)
                case ThinkingDelta(text=text):
                    turn.thinking.append(text)
                    yield MessageDelta(turn.message_id, text, thinking=True)
                case ProviderActivity():
                    pass
                case ToolCallReady(call=call):
                    turn.calls.append(call)
                case NativeReady(content=content):
                    turn.native = content
                case UsageReport(usage=delta, last=last):
                    self._usage = self._usage + delta
                    self.spend("main", "", delta)
                    current = last or delta
                    if current.prompt_tokens:
                        self._context_tokens = current.prompt_tokens
                        self._measured = measured
                        self._hit = hit_rate(current)
                        self._check_compaction_helped()
                    yield self.fill()
                case Stop(reason=reason):
                    turn.stop = reason

    async def _run_tools(
        self,
        calls: Sequence[ToolCallRequest],
        provenance: Provenance,
        cancel: asyncio.Event,
        repeats: Repeats,
        circling: list[bool],
    ) -> AsyncIterator[AgentEvent]:
        """Run a turn's tool calls and record their results. A `RunEnd` is the last event when
        the run must stop here: it went on circling after it was told, or it was cancelled.
        `circling` gets an item when the calls made a first full circle, for the caller to tell
        the model."""
        called_away = False
        for group in self._runner.groups(calls):
            if called_away:
                # Not shown: nothing failed, and the text is for the model.
                for call in group:
                    self._answer(call, self._runner.skip(call, CALLED_AWAY)[1].result)
                continue
            results: dict[str, ToolResult] = {}
            async for event in self._runner.run_group(group, provenance, cancel):
                if isinstance(event, ToolEnd):
                    results[event.call_id] = event.result
                    if len(group) == 1:
                        self._answer(group[0], event.result)
                yield event
            if len(group) > 1:
                # Calls that ran side by side are answered in the order the model made them.
                for call in group:
                    if call.id in results:
                        self._answer(call, results[call.id])
            if cancel.is_set():
                yield RunEnd(RunEndReason.ABORTED, self._usage)
                return
            called_away = any(result.called_away for result in results.values())
            for call in group:
                if call.id not in results:
                    continue
                match repeats.saw(call, results[call.id]):
                    case "stop" if circling:
                        pass  # the same turn: the model has not read the warning yet
                    case "stop":
                        yield RunEnd(RunEndReason.LIMIT, self._usage, REPEATED)
                        return
                    case "warn":
                        circling.append(True)
                    case "fine":
                        pass

    def _declare_loaded_tools(self) -> tuple[str, ...]:
        """Tools loaded this turn are declared from the next model call on; their names."""
        if self._prompt is None or self._tools.revision == self._revision:
            return ()
        self._revision = self._tools.revision
        known = {schema.name for schema in self._prompt[1]}
        schemas = self._tools.schemas()
        self._prompt = (self._prompt[0], schemas)
        return tuple(schema.name for schema in schemas if schema.name not in known)

    def _threshold_of(self, window: int) -> int:
        # A window smaller than twice the reserve still gets half of itself for the conversation.
        return min(max(window - self._limits.compact_reserve, window // 2), self._limits.compact_at)

    def _threshold(self) -> int | None:
        """The size at which the conversation is summarized; None before the window is known."""
        return self._threshold_of(self._window) if self._window is not None else None

    def _tokens(self) -> int:
        """The provider's last count of the prompt, plus an estimate of what came after it; before
        any count, an estimate of all of it."""
        counted = self._context_tokens or head_tokens(*self._prompt_parts())
        added = self._conversation[self._measured :]
        return counted + sum(estimate_tokens(message) for message in added)

    async def learn_window(self) -> bool:
        """Ask the provider how much its model takes in; whether that was news. The host's own
        setting stands."""
        if self._limits.context_window is not None:
            return False
        provider = self._models.main.inner
        ask = getattr(provider, "context_window", None)
        learned = await ask() if ask is not None else None
        if not learned or provider is not self._models.main.inner:
            return False  # it does not know, or the model was changed in the meantime
        news = (learned, True) != (self._window, self._window_known)
        self._window, self._window_known = learned, True
        return news

    async def _window_by_now(self) -> bool:
        """`learn_window` for a run, which never waits for it: an answer that takes a request is
        picked up by a later step."""
        if self._learning is None:
            self._learning = asyncio.create_task(self.learn_window(), name="learn-window")
        done, _ = await asyncio.wait({self._learning}, timeout=0)
        if not done:
            return False
        learned, self._learning = self._learning.result(), None
        return learned

    def _assumed_window(self) -> int:
        least = getattr(self._models.main.inner, "least_window", None)
        return least if isinstance(least, int) else FALLBACK_WINDOW

    def _should_compact(self) -> bool:
        if len(self._conversation) < 2:
            return False
        if self._compact_requested:
            return True
        if self._verify_compaction:
            return False  # just done: the next call says what it brought
        # Until somebody says how big the window is, only an overflow compacts.
        threshold = self._threshold()
        return not self._compaction_failed and threshold is not None and self._tokens() >= threshold

    def _check_compaction_helped(self) -> None:
        if not self._verify_compaction:
            return
        self._verify_compaction = False
        threshold = self._threshold()
        if threshold is not None and self._context_tokens >= threshold:
            self._compaction_failed = True
            log.warning(
                "agent.compaction_ineffective",
                prompt_tokens=self._context_tokens,
                window=self._window,
            )

    async def _compact(
        self, prompt: UserTurn | None, cancel: asyncio.Event, reason: str
    ) -> Compacted:
        """Summarize the older part of the conversation and keep the newest part as it is."""
        self._compact_requested = False
        self._compacting = True
        try:
            return await self._compact_now(prompt, cancel, reason)
        finally:
            self._compacting = False

    async def _compact_now(
        self, prompt: UserTurn | None, cancel: asyncio.Event, reason: str
    ) -> Compacted:
        first = self._conversation[0] if self._conversation else None
        previous = first.text if isinstance(first, SummaryTurn) else None
        start = 1 if previous is not None else 0
        threshold = self._threshold()
        budget = min(self._limits.keep_recent, threshold // 2 if threshold else 1 << 62)
        end = cut(self._conversation, start, budget) or len(self._conversation)
        history = self._conversation[start:end]
        written = await self._hooks.summary(history, previous)
        if written is not None:
            summary, role = written, "hook"
        else:
            summary, role = await self._summarize(history, previous, cancel)
        summary = with_files(summary, history, previous, self._still_open())
        tail = self._conversation[end:]
        before = self._tokens()
        self._conversation = compacted(summary, tail, prompt)
        self._context_tokens = 0
        self._measured = 0
        self._verify_compaction = True
        log.info(
            "context.compacted",
            reason=reason,
            role=role,
            tokens_before=before,
            tokens_after=self._tokens(),
            summarized=len(history),
            kept=len(tail),
            summary_chars=len(summary),
        )
        return Compacted(summary, before, kept_from=kept_from(tail[0]) if tail else None)

    async def _summarize(
        self, history: Sequence[Message], previous: str | None, cancel: asyncio.Event
    ) -> tuple[str, str]:
        """A checkpoint of the conversation.

        Without a fast model, the main model is asked at the conversation's end: the request is
        the agent's own with one more message, so it reads what the provider has cached instead
        of writing it all again, and it sees the tool results whole. A fast model, or that failing,
        gets the older part written out as text in a request of its own.
        """
        if self._conversation and self._models.helper is None:
            sent = await self._hooks.request(self._request())
            request = sent.model_copy(
                update={
                    "messages": (*sent.messages, LlmMessage(role="user", content=IN_PLACE_PROMPT))
                }
            )
            try:
                return await self._models.tagged(
                    request,
                    cancel,
                    tag="summary",
                    purpose="compact",
                    counted=self._count,
                    main=True,
                )
            except CompactionFailed as error:
                if cancel.is_set():
                    raise
                log.warning("agent.compaction_in_place_failed", error=str(error))
        request = LlmRequest(
            system=SUMMARY_SYSTEM,
            messages=(LlmMessage(role="user", content=summary_request(history, previous)),),
        )
        return await self._models.tagged(
            request, cancel, tag="summary", purpose="compact", counted=self._count
        )

    async def brief(
        self, instruction: str, *, provenance: Provenance, cancel: asyncio.Event
    ) -> str:
        """Write a briefing of the conversation, outside any run, without changing it. The
        prompt is the one a run of whoever asked for it would get."""
        history = settled(self._conversation)
        if not history:
            return ""
        request = LlmRequest(
            system=system_text(self._sections(provenance)),
            messages=(
                *to_llm(history, documents=False),
                LlmMessage(role="user", content=instruction),
            ),
            tools=self._tools.schemas(),
        )
        try:
            text, _ = await self._models.tagged(
                request, cancel, tag=BRIEFING_TAG, purpose="briefing"
            )
        except CompactionFailed as error:
            raise BriefingFailed(str(error)) from error
        return text

    async def ask(
        self,
        question: str,
        *,
        history: bool,
        main: bool,
        provenance: Provenance,
        cancel: asyncio.Event,
    ) -> str:
        """Answer one question outside any run, without changing the conversation. The prompt
        is the one a run of whoever asks would get."""
        documents = main and self.sees_documents
        past = to_llm(settled(self._conversation), documents=documents) if history else ()
        request = LlmRequest(
            system=system_text(self._sections(provenance)),
            messages=(*past, LlmMessage(role="user", content=question + ASIDE)),
            tools=self._tools.schemas(),
        )
        return await self._models.answer(request, cancel, main=main)

    async def title(self, asked: str) -> str:
        """A name for a session that began with `asked`; empty when the model gave none."""
        request = LlmRequest(
            system=TITLE_SYSTEM,
            messages=(LlmMessage(role="user", content=tag("first_prompt", asked)),),
        )
        return await self._models.title(request, asyncio.Event())

    def _count(self, usage: Usage) -> None:
        self._usage = self._usage + usage

    def _next_input(self, *, has_tool_calls: bool) -> list[UserTurn]:
        if self._steer:
            steered = list(self._steer)
            self._steer.clear()
            self._runner.nobody_waits()
            return steered
        if not has_tool_calls and self._follow_up:
            return [self._follow_up.popleft()]
        return []

    def _resilient(self, provider: LLMProvider) -> ResilientProvider:
        return ResilientProvider(
            provider,
            first_token_timeout_s=self._limits.first_token_timeout_s,
            idle_timeout_s=self._limits.idle_timeout_s,
            retries=self._limits.retries,
            retry_delay_s=self._limits.retry_delay_s,
        )

    def _prompt_parts(self) -> tuple[Sections, tuple[ToolSchema, ...]]:
        # A run keeps the system prompt and tool list it started with, so MCP servers or skills
        # changing mid-run do not rewrite the request prefix the provider has cached.
        return self._prompt or (self._context.sections(), self._tools.schemas())

    def _parts(self, tokens: int) -> tuple[ContextPart, ...]:
        sections, tools = self._prompt_parts()
        return context_parts(
            sections, tools, self._conversation, tokens=tokens, counted=bool(self._context_tokens)
        )

    def _request(self) -> LlmRequest:
        sections, tools = self._prompt_parts()
        return LlmRequest(
            system=system_text(sections),
            messages=to_llm(self._sent_conversation(), documents=self.sees_documents),
            tools=tools,
        )

    def _sent_conversation(self) -> list[Message]:
        """The conversation as the model is sent it: old tool results shortened, unless the
        provider keeps the history itself and must be sent the same messages as before."""
        if getattr(self.provider, "keeps_history", False):
            return list(self._conversation)
        return trimmed(self._conversation)

    def _answer(self, call: ToolCallRequest, result: ToolResult) -> None:
        self._conversation.append(
            ToolResultTurn(
                call_id=call.id,
                name=call.name,
                content=result.content,
                is_error=result.is_error,
                images=result.images,
            )
        )

    def _drop_images(self, reason: str) -> bool:
        """Forget every picture and PDF, so one the provider does not take does not end this run
        and each later one. The agent is told why, and can make a smaller copy."""
        dropped = False
        for index, message in enumerate(self._conversation):
            if not isinstance(message, UserTurn | ToolResultTurn) or not message.images:
                continue
            field = "text" if isinstance(message, UserTurn) else "content"
            removed = (
                f"[{len(message.images)} picture(s) or PDF(s) removed: the request with them was "
                f"refused: {reason}]"
            )
            note = f"{getattr(message, field)}\n\n{removed}"
            self._conversation[index] = message.model_copy(update={"images": (), field: note})
            dropped = True
        return dropped

    def _settle(self) -> None:
        for index in range(len(self._conversation) - 1, -1, -1):
            message = self._conversation[index]
            if isinstance(message, AssistantTurn):
                answered = {
                    m.call_id
                    for m in self._conversation[index + 1 :]
                    if isinstance(m, ToolResultTurn)
                }
                for call in message.tool_calls:
                    if call.id not in answered:
                        self._conversation.append(
                            ToolResultTurn(
                                call_id=call.id,
                                name=call.name,
                                content="Not executed: run interrupted",
                                is_error=True,
                            )
                        )
                return


_UNFINISHED: dict[StopReason, str] = {
    "max_tokens": "Not executed: the response hit the output limit before the call was complete",
    "refusal": "Not executed: the model declined the request",
}
