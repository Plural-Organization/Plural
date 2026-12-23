import asyncio
import itertools
import random
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from typing import Final, cast

import structlog

from plural.agent.loop.interrupt import Interrupted, interruptible
from plural.agent.providers.base import (
    LlmEvent,
    LLMProvider,
    LlmRequest,
    ProviderActivity,
    ProviderBusy,
    ProviderError,
    TextDelta,
    ThinkingDelta,
    whole,
)

log = structlog.get_logger(__name__)

# A provider may ask for a wait longer than a person would sit through; the retry comes sooner.
MAX_RETRY_AFTER_S: Final = 60.0


def retry_delay(base_s: float, attempt: int, asked_s: float | None, spread: float) -> float:
    """How long to wait before the next try. The backoff doubles each time and is spread over its
    upper half (`spread` in 0..1), so rooms that were refused together do not all come back in the
    same instant. A wait the provider asked for is kept when it is longer."""
    backoff = base_s * 2**attempt * (0.5 + 0.5 * spread)
    if asked_s is None:
        return backoff
    return max(backoff, min(asked_s, MAX_RETRY_AFTER_S))


class _WholeCharacters:
    """A service that cuts its text by UTF-16 units ends one piece with half of an emoji and
    starts the next with the rest: the first half waits here for the second."""

    def __init__(self) -> None:
        self._half = ""

    def feed(self, event: LlmEvent) -> LlmEvent | None:
        if isinstance(event, TextDelta | ThinkingDelta):
            text = self._half + event.text
            self._half = text[-1] if "\ud800" <= text[-1:] <= "\udbff" else ""
            text = whole(text.removesuffix(self._half))
            if text == event.text:
                return event
            return type(event)(text=text) if text else None
        given = event.model_dump()
        clean = _each_text(given)
        return event if clean == given else type(event).model_validate(clean)


def _each_text(value: object) -> object:
    if isinstance(value, str):
        return whole(value)
    if isinstance(value, dict):
        items = cast("dict[str, object]", value).items()
        return {whole(key): _each_text(item) for key, item in items}
    if isinstance(value, list | tuple):
        items = cast("list[object] | tuple[object, ...]", value)
        return type(items)(_each_text(item) for item in items)
    return value


class ResilientProvider:
    """Retries a busy provider before it streams, fails a stream that goes silent, and gives out
    what the model wrote in whole characters."""

    def __init__(
        self,
        inner: LLMProvider,
        *,
        first_token_timeout_s: float,
        idle_timeout_s: float,
        retries: int,
        retry_delay_s: float,
        spread: Callable[[], float] = random.random,
    ) -> None:
        self.inner = inner
        self._first_token_timeout_s = first_token_timeout_s
        self._idle_timeout_s = idle_timeout_s
        self._retries = retries
        self._retry_delay_s = retry_delay_s
        self._spread = spread

    async def close(self) -> None:
        close = getattr(self.inner, "close", None)
        if close is not None:
            await close()

    async def stream(
        self, request: LlmRequest, *, cancel: asyncio.Event
    ) -> AsyncIterator[LlmEvent]:
        for attempt in itertools.count():
            started = False
            try:
                async for event in self._attempt(request, cancel):
                    started = True
                    yield event
                return
            except ProviderBusy as error:
                if started or attempt >= self._retries:
                    raise
                delay = retry_delay(
                    self._retry_delay_s, attempt, error.retry_after_s, self._spread()
                )
                log.warning(
                    "agent.provider_busy", error=str(error), attempt=attempt + 1, delay=delay
                )
                try:
                    await interruptible(asyncio.sleep(delay), cancel)
                except Interrupted:
                    return

    async def _attempt(self, request: LlmRequest, cancel: asyncio.Event) -> AsyncIterator[LlmEvent]:
        stream = self.inner.stream(request, cancel=cancel).__aiter__()
        limit = self._first_token_timeout_s
        event_count = 0
        last_event_kind: str | None = None
        characters = _WholeCharacters()
        # One wait on the cancel event for the whole stream: a fast model sends hundreds of
        # events a second, and a new task per event for it was most of this wrapper's cost.
        stop = asyncio.create_task(cancel.wait())
        try:
            while True:
                step = asyncio.ensure_future(anext(stream))
                try:
                    await asyncio.wait(
                        {step, stop}, timeout=limit, return_when=asyncio.FIRST_COMPLETED
                    )
                finally:
                    if not step.done():
                        step.cancel()
                        await asyncio.gather(step, return_exceptions=True)
                if step.cancelled():
                    if stop.done():
                        return
                    log.warning(
                        "agent.provider_timeout",
                        provider=type(self.inner).__name__,
                        timeout_s=limit,
                        events_received=event_count,
                        last_event_kind=last_event_kind,
                    )
                    raise ProviderError(f"model produced no output for {limit:g}s") from None
                try:
                    event = step.result()
                except StopAsyncIteration:
                    return
                event_count += 1
                last_event_kind = event.kind
                if isinstance(event, ProviderActivity):
                    last_event_kind = event.source
                    continue
                limit = self._idle_timeout_s
                if (event := characters.feed(event)) is not None:
                    yield event
        finally:
            stop.cancel()
            await asyncio.gather(stop, return_exceptions=True)
            if isinstance(stream, AsyncGenerator):
                await stream.aclose()
