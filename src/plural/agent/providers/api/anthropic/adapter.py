import asyncio
import time
from collections.abc import AsyncIterator, Iterable
from typing import Final, Literal, cast
from urllib.parse import urlparse

import anthropic
from anthropic import AsyncAnthropic, omit
from anthropic.types.beta import (
    BetaContentBlockParam,
    BetaImageBlockParam,
    BetaMessage,
    BetaMessageParam,
    BetaRawContentBlockDeltaEvent,
    BetaRequestDocumentBlockParam,
    BetaTextDelta,
    BetaThinkingConfigAdaptiveParam,
    BetaThinkingDelta,
    BetaToolParam,
    BetaToolUseBlockParam,
    BetaUsage,
)
from pydantic import JsonValue

from plural.agent.providers.base import (
    PDF,
    ContextOverflow,
    Effort,
    LlmEvent,
    LlmImage,
    LlmMessage,
    LlmRequest,
    NativeContent,
    NativeReady,
    ProviderActivity,
    ProviderBusy,
    ProviderError,
    Stop,
    StopReason,
    TextDelta,
    ThinkingDelta,
    ToolCallReady,
    ToolCallRequest,
    ToolSchema,
    UsageReport,
    is_retryable_status,
    no_connection,
    retry_after_s,
)
from plural.agent.providers.windows import WINDOW_RETRY_S
from plural.protocol.models import Usage

PROVIDER: Final = "anthropic"
DEFAULT_MODEL: Final = "claude-opus-5-6"
DEFAULT_MAX_TOKENS: Final = 64_000
FALLBACK_BETA: Final = "server-side-fallback-2026-07-01"
FALLBACK_MODELS: Final = frozenset(
    {
        "claude-fable-5-2",
        "claude-fable-5-1",
        "claude-opus-5-6",
        "claude-opus-5-5",
        "claude-opus-5",
        "claude-sonnet-5-6",
        "claude-sonnet-5-5",
    }
)
BINDING_BETA: Final = "thinking-binding-controls-2026-08-01"

_STOP_REASONS: Final[dict[str, StopReason]] = {
    "tool_use": "tool_use",
    "max_tokens": "max_tokens",
    "model_context_window_exceeded": "max_tokens",
    "refusal": "refusal",
}


def _is_anthropic(base_url: str) -> bool:
    """Whether the address is Anthropic's own, by its host, not by a substring of the address."""
    host = urlparse(base_url).hostname or ""
    return host == "anthropic.com" or host.endswith(".anthropic.com")


# A run waits for the answer, so a slow one goes without.
WINDOW_TIMEOUT_S: Final = 5.0


class AnthropicProvider:
    """Anthropic's Messages API, or a service that speaks it."""

    def __init__(
        self,
        *,
        api_key: str,
        model: str = DEFAULT_MODEL,
        max_tokens: int = DEFAULT_MAX_TOKENS,
        effort: Effort | None = None,
        base_url: str | None = None,
        client: AsyncAnthropic | None = None,
    ) -> None:
        self._client = client or AsyncAnthropic(api_key=api_key, base_url=base_url)
        self._model = model
        self._max_tokens = max_tokens
        self._effort: Effort | None = effort
        self._window: int | None = None
        self._window_asked = False
        self._window_retry = 0.0
        self._own = base_url is None or _is_anthropic(base_url)
        # Anthropic reads a PDF itself; a service that only speaks its API may not.
        self.supports_documents = self._own

    async def context_window(self) -> int | None:
        """How many tokens the model takes in, as the Models API says. Asked once, or again a
        while after the service was not reached."""
        if not self._window_asked and time.monotonic() >= self._window_retry:
            try:
                info = await self._client.with_options(
                    timeout=WINDOW_TIMEOUT_S, max_retries=0
                ).beta.models.retrieve(self._model)
            except anthropic.APIConnectionError:
                self._window_retry = time.monotonic() + WINDOW_RETRY_S
                return None
            except anthropic.APIError:
                self._window_asked = True
                return None
            self._window_asked = True
            self._window = info.max_input_tokens
        return self._window

    def _thinking(self) -> BetaThinkingConfigAdaptiveParam | None:
        if self._model.startswith("claude-haiku-4-5"):
            return None
        thinking: BetaThinkingConfigAdaptiveParam = {"type": "adaptive", "display": "summarized"}
        if self._own:
            # Thinking is bound to what came before it, and that changes here: old tool results
            # are shortened, and each run builds its own system prompt and tools. Without this,
            # newer models refuse the whole request instead of going on without that thinking.
            thinking["block_binding"] = {"prefix_mismatch_behavior": "drop_block"}
        return thinking

    async def stream(
        self, request: LlmRequest, *, cancel: asyncio.Event
    ) -> AsyncIterator[LlmEvent]:
        fallback = self._model in FALLBACK_MODELS
        thinking = self._thinking()
        betas = [FALLBACK_BETA] if fallback else []
        if thinking and "block_binding" in thinking:
            betas.append(BINDING_BETA)
        try:
            async with self._client.beta.messages.stream(
                model=self._model,
                max_tokens=self._max_tokens,
                system=[{"type": "text", "text": request.system}],
                messages=to_messages(request.messages),
                tools=[_tool(schema) for schema in request.tools] or omit,
                cache_control={"type": "ephemeral"},
                thinking=thinking or omit,
                output_config={"effort": self._effort} if self._effort else omit,
                fallbacks="default" if fallback else omit,
                betas=betas or omit,
            ) as stream:
                async for event in stream:
                    if cancel.is_set():
                        return
                    match event:
                        case BetaRawContentBlockDeltaEvent(delta=BetaTextDelta(text=text)):
                            yield TextDelta(text=text)
                        case BetaRawContentBlockDeltaEvent(
                            delta=BetaThinkingDelta(thinking=text)
                        ) if text:
                            yield ThinkingDelta(text=text)
                        case _:
                            # Tool input, signatures and block boundaries carry no text but show
                            # the model is still working, for example while it writes a long file.
                            yield ProviderActivity(source=getattr(event, "type", "event"))
                message = await stream.get_final_message()
        except anthropic.APIError as error:
            if _overflows(error):
                raise ContextOverflow(_describe(error)) from error
            if _busy(error):
                wait = (
                    retry_after_s(error.response.headers)
                    if isinstance(error, anthropic.APIStatusError)
                    else None
                )
                raise ProviderBusy(_describe(error), retry_after_s=wait) from error
            raise ProviderError(_describe(error)) from error
        except (ValueError, RuntimeError, AssertionError) as error:
            # What the library raises for a line that is no JSON, events out of order and none.
            raise ProviderError(f"anthropic: the answer cannot be read: {error}") from error
        for event in _finish(message):
            yield event


def to_messages(messages: Iterable[LlmMessage]) -> list[BetaMessageParam]:
    merged: list[BetaMessageParam] = []
    for message in messages:
        role: Literal["user", "assistant"] = "assistant" if message.role == "assistant" else "user"
        blocks = _blocks(message)
        if not blocks:
            continue
        if merged and merged[-1]["role"] == role:
            previous = cast("list[BetaContentBlockParam]", merged[-1]["content"])
            previous.extend(blocks)
        else:
            merged.append(_message(role, blocks))
    return merged


def _message(
    role: Literal["user", "assistant"], blocks: list[BetaContentBlockParam]
) -> BetaMessageParam:
    if role == "assistant":
        return {"role": "assistant", "content": blocks}
    return {"role": "user", "content": blocks}


def _blocks(message: LlmMessage) -> list[BetaContentBlockParam]:
    match message.role:
        case "user":
            return [*map(_image, message.images), {"type": "text", "text": message.content}]
        case "tool":
            return [
                {
                    "type": "tool_result",
                    "tool_use_id": message.tool_call_id or "",
                    "content": (
                        [{"type": "text", "text": message.content}, *map(_image, message.images)]
                        if message.images
                        else message.content
                    ),
                    "is_error": message.is_error,
                }
            ]
        case "assistant":
            if message.native is not None and message.native.provider == PROVIDER:
                return cast("list[BetaContentBlockParam]", list(message.native.blocks))
            blocks: list[BetaContentBlockParam] = []
            if message.content:
                blocks.append({"type": "text", "text": message.content})
            blocks.extend(_tool_use(call) for call in message.tool_calls)
            return blocks


def _image(image: LlmImage) -> BetaImageBlockParam | BetaRequestDocumentBlockParam:
    if image.media_type == PDF:
        return {
            "type": "document",
            "source": {"type": "base64", "media_type": PDF, "data": image.data},
        }
    return {
        "type": "image",
        "source": {"type": "base64", "media_type": image.media_type, "data": image.data},
    }


def _tool_use(call: ToolCallRequest) -> BetaToolUseBlockParam:
    args = cast("dict[str, object]", call.args)
    return {"type": "tool_use", "id": call.id, "name": call.name, "input": args}


def _tool(schema: ToolSchema) -> BetaToolParam:
    return {
        "name": schema.name,
        "description": schema.description,
        "input_schema": cast("dict[str, object]", schema.parameters),
    }


def _finish(message: BetaMessage) -> Iterable[LlmEvent]:
    for block in message.content:
        if block.type == "tool_use":
            yield ToolCallReady(call=_call(block.id, block.name, block.input))
    blocks = tuple(
        cast("JsonValue", block.model_dump(mode="json", exclude_none=True))
        for block in message.content
    )
    yield NativeReady(content=NativeContent(provider=PROVIDER, blocks=blocks))
    yield UsageReport(usage=_usage(message.usage))
    yield Stop(reason=_STOP_REASONS.get(message.stop_reason or "", "end_turn"))


def _call(call_id: str, name: str, raw: object) -> ToolCallRequest:
    if not isinstance(raw, dict):
        return ToolCallRequest(id=call_id, name=name, parse_error="arguments are not an object")
    return ToolCallRequest(id=call_id, name=name, args=cast("dict[str, JsonValue]", raw))


def _usage(usage: BetaUsage) -> Usage:
    return Usage(
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        cache_read_tokens=usage.cache_read_input_tokens or 0,
        cache_write_tokens=usage.cache_creation_input_tokens or 0,
    )


def _overflows(error: anthropic.APIError) -> bool:
    return isinstance(error, anthropic.BadRequestError) and "prompt is too long" in error.message


def _busy(error: anthropic.APIError) -> bool:
    if isinstance(error, anthropic.APIStatusError):
        return is_retryable_status(error.status_code)
    return isinstance(error, anthropic.APIConnectionError)


def _describe(error: anthropic.APIError) -> str:
    if isinstance(error, anthropic.APIStatusError):
        return f"anthropic {error.status_code}: {error.message}"
    if isinstance(error, anthropic.APIConnectionError):
        return f"anthropic: {no_connection(error, error.request.url.host)}"
    return f"anthropic: {error.message}"
