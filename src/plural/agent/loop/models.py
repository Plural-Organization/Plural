"""The models a loop calls: the main one, and a cheaper helper for summaries, briefings and side
questions. Each is wrapped to retry when busy and to fail when silent; every request can be dumped,
and what each model spends is counted by who it was for."""

import asyncio
from collections import Counter
from collections.abc import AsyncIterator, Callable
from typing import Protocol, runtime_checkable

import structlog

from plural.agent.context.compaction import CompactionFailed, extract_tagged
from plural.agent.context.telemetry import RequestDump, observed
from plural.agent.loop.events import Spend
from plural.agent.providers.base import (
    LlmEvent,
    LLMProvider,
    LlmRequest,
    ProviderError,
    Stop,
    TextDelta,
    ToolCallReady,
    UsageReport,
)
from plural.agent.providers.resilient import ResilientProvider
from plural.agent.tracing import Span
from plural.protocol.models import SpanKind, Usage

log = structlog.get_logger(__name__)


class AskFailed(Exception):
    pass


@runtime_checkable
class Asides(Protocol):
    """A provider that keeps the conversation itself, and can be had a second time beside it."""

    def aside(self) -> LLMProvider: ...


class Models:
    def __init__(
        self,
        main: LLMProvider,
        helper: LLMProvider | None,
        *,
        wrap: Callable[[LLMProvider], ResilientProvider],
        dump: RequestDump | None,
        main_role: str = "main",
    ) -> None:
        self._wrap = wrap
        self._main_role = main_role
        self.dump = dump
        # The span model calls open under: the run's, while one is going.
        self.span: Span | None = None
        self.main = wrap(main)
        self.helper = wrap(helper) if helper is not None else None
        self._spending: dict[tuple[str, str], Spend] = {}
        self._closing: set[asyncio.Task[None]] = set()
        # How many sub-agents were given each provider, by identity, and the providers that were
        # replaced while one still had them.
        self._lent: Counter[int] = Counter()
        self._retired: list[LLMProvider] = []

    def swap(self, main: LLMProvider, helper: LLMProvider | None) -> None:
        """Use other models from the next request on; the ones left go are closed meanwhile, or
        when the last sub-agent that has them lets go."""
        replaced = [wrapper.inner for wrapper in (self.main, self.helper) if wrapper]
        self.main = self._wrap(main)
        self.helper = self._wrap(helper) if helper is not None else None
        for previous in replaced:
            if previous in (main, helper):
                continue
            if self._lent[id(previous)]:
                self._retired.append(previous)
            else:
                self._close(previous)

    def lend(self, provider: LLMProvider) -> None:
        """A sub-agent keeps this provider until `give_back`, also when it is replaced here."""
        self._lent[id(provider)] += 1

    def give_back(self, provider: LLMProvider) -> None:
        self._lent[id(provider)] -= 1
        if self._lent[id(provider)]:
            return
        del self._lent[id(provider)]
        if any(provider is retired for retired in self._retired):
            self._retired = [left for left in self._retired if left is not provider]
            self._close(provider)

    def _close(self, provider: LLMProvider) -> None:
        close = getattr(provider, "close", None)
        if close is not None:
            task = asyncio.create_task(close())
            self._closing.add(task)
            task.add_done_callback(self._closing.discard)

    async def close(self) -> None:
        for wrapper in (self.main, self.helper):
            if wrapper is not None:
                self._close(wrapper.inner)
        for provider in self._retired:
            self._close(provider)
        self._retired = []
        await asyncio.gather(*self._closing, return_exceptions=True)

    def role(self, provider: LLMProvider) -> str:
        return "fast" if provider is self.helper else "main"

    def spend(self, role: str, who: str, usage: Usage, *, uses: int = 0) -> None:
        key = (role, who)
        previous = self._spending.get(key, Spend(role, who, Usage(), 0))
        self._spending[key] = Spend(role, who, previous.usage + usage, previous.uses + uses)

    def take_spending(self) -> tuple[Spend, ...]:
        spending = tuple(
            spend
            for spend in self._spending.values()
            if spend.uses or spend.usage.prompt_tokens or spend.usage.output_tokens
        )
        self._spending = {}
        return spending

    def stream(
        self,
        request: LlmRequest,
        cancel: asyncio.Event,
        provider: LLMProvider | None = None,
        *,
        purpose: str = "turn",
    ) -> AsyncIterator[LlmEvent]:
        """One request to a model, the main one unless named, dumped and logged."""
        chosen = provider or self.main
        role = self.role(chosen)
        # A sub-agent's own main model may be its parent's fast one.
        model = self._main_role if role == "main" else role
        span = self.span.child(SpanKind.LLM, purpose, model=model) if self.span else None
        return observed(
            chosen.stream(request, cancel=cancel),
            request,
            purpose=purpose,
            role=role,
            span=span,
            dump=self.dump,
        )

    async def tagged(
        self,
        request: LlmRequest,
        cancel: asyncio.Event,
        *,
        tag: str,
        purpose: str,
        counted: Callable[[Usage], None] | None = None,
        main: bool = False,
    ) -> tuple[str, str]:
        """The text in `<tag>` of a model's answer, and which model wrote it: the helper first,
        the main model when the helper fails, or the main model alone when `main` asks for it.
        `counted` gets each usage report, for a caller that counts what its own work spent."""
        for provider in (self.main,) if main else (self.helper, self.main):
            if provider is None:
                continue
            try:
                text = await self._tagged(request, provider, cancel, tag, purpose, counted)
            except CompactionFailed as error:
                if cancel.is_set() or provider is self.main:
                    raise
                what = "compaction" if purpose == "compact" else purpose
                log.warning(f"agent.helper_{what}_failed", error=str(error))
                continue
            role = self.role(provider)
            self.spend(role, purpose, Usage(), uses=1)
            return text, role
        raise CompactionFailed("no model is available")

    async def _tagged(
        self,
        request: LlmRequest,
        provider: LLMProvider,
        cancel: asyncio.Event,
        tag: str,
        purpose: str,
        counted: Callable[[Usage], None] | None,
    ) -> str:
        text: list[str] = []
        called = False
        cut_off = False
        role = self.role(provider)
        try:
            async for event in self.stream(request, cancel, provider, purpose=purpose):
                match event:
                    case TextDelta(text=chunk):
                        text.append(chunk)
                    case ToolCallReady():
                        called = True
                    case Stop(reason="max_tokens"):
                        cut_off = True
                    case UsageReport(usage=delta):
                        if counted is not None:
                            counted(delta)
                        self.spend(role, purpose, delta)
                    case _:
                        pass
        except ProviderError as error:
            raise CompactionFailed(str(error)) from error
        found = extract_tagged("".join(text), tag)
        if cut_off:
            raise CompactionFailed("the summary was cut off at the output limit")
        if cancel.is_set() or called or not found:
            raise CompactionFailed("the model did not produce a summary")
        return found

    async def title(self, request: LlmRequest, cancel: asyncio.Event) -> str:
        """A session's name in `<title>`, asked beside a run that may be going: an agent CLI's own
        process stays with the conversation, and the question is no part of the run's trace."""
        provider = self.helper or self.main
        role = self.role(provider)
        aside = provider.inner.aside() if isinstance(provider.inner, Asides) else None
        text: list[str] = []
        try:
            events = observed(
                (self._wrap(aside) if aside else provider).stream(request, cancel=cancel),
                request,
                purpose="title",
                role=role,
                dump=self.dump,
            )
            async for event in events:
                match event:
                    case TextDelta(text=chunk):
                        text.append(chunk)
                    case UsageReport(usage=delta):
                        self.spend(role, "title", delta)
                    case _:
                        pass
        except ProviderError as error:
            raise AskFailed(str(error)) from error
        finally:
            if aside is not None:
                self._close(aside)
        self.spend(role, "title", Usage(), uses=1)
        return extract_tagged("".join(text), "title")

    async def answer(self, request: LlmRequest, cancel: asyncio.Event, *, main: bool) -> str:
        """A plain text answer, from the helper first unless `main` asks for the main model."""
        providers = [self.main] if main else [p for p in (self.helper, self.main) if p]
        for provider in providers:
            role = self.role(provider)
            text: list[str] = []
            try:
                async for event in self.stream(request, cancel, provider, purpose="ask"):
                    match event:
                        case TextDelta(text=chunk):
                            text.append(chunk)
                        case UsageReport(usage=delta):
                            self.spend(role, "plugin", delta)
                        case _:
                            pass
            except ProviderError as error:
                if cancel.is_set() or provider is self.main:
                    raise AskFailed(str(error)) from error
                log.warning("agent.helper_ask_failed", error=str(error))
                continue
            self.spend(role, "plugin", Usage(), uses=1)
            reply = "".join(text).strip()
            if not reply:
                raise AskFailed("the model gave no answer")
            return reply
        raise AskFailed("no model is available")
