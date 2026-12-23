import asyncio
import json
import time
from collections.abc import AsyncIterator, Iterable
from dataclasses import dataclass, field
from typing import Final, cast
from uuid import uuid4

import openai
from openai import AsyncOpenAI, omit
from openai.types import CompletionUsage
from openai.types.chat import (
    ChatCompletionMessageParam,
    ChatCompletionMessageToolCallParam,
    ChatCompletionToolParam,
)
from openai.types.chat.chat_completion_chunk import ChoiceDelta, ChoiceDeltaToolCall
from pydantic import JsonValue

from plural.agent.providers.arguments import read_arguments
from plural.agent.providers.base import (
    ContextOverflow,
    Effort,
    LlmEvent,
    LlmImage,
    LlmMessage,
    LlmRequest,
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
from plural.agent.providers.windows import WINDOW_RETRY_S, Published, listed
from plural.protocol.models import Usage

# A run waits for the answer, so a service slow to list its models goes without.
WINDOW_TIMEOUT_S: Final = 5.0
REASONING_FIELDS: Final = ("reasoning_content", "reasoning")

_STOP_REASONS: Final[dict[str, StopReason]] = {
    "tool_calls": "tool_use",
    "function_call": "tool_use",
    "length": "max_tokens",
    "content_filter": "refusal",
}


@dataclass(slots=True)
class _PendingCall:
    id: str = ""
    name: str = ""
    arguments: list[str] = field(default_factory=list[str])

    def request(self) -> ToolCallRequest:
        raw = "".join(self.arguments) or "{}"
        try:
            args = read_arguments(raw)
        except ValueError as error:
            return ToolCallRequest(id=self.id, name=self.name, parse_error=f"invalid JSON: {error}")
        if not isinstance(args, dict):
            return ToolCallRequest(
                id=self.id, name=self.name, parse_error="arguments are not an object"
            )
        return ToolCallRequest(id=self.id, name=self.name, args=cast("dict[str, JsonValue]", args))


class OpenAIProvider:
    def __init__(
        self,
        *,
        api_key: str,
        model: str,
        base_url: str | None = None,
        max_tokens: int | None = None,
        effort: Effort | None = None,
        client: AsyncOpenAI | None = None,
    ) -> None:
        self._client = client or AsyncOpenAI(api_key=api_key, base_url=base_url)
        self._model = model
        self._max_tokens = max_tokens
        self._effort: Effort | None = effort
        self._window: int | None = None
        self._window_asked = False
        self._window_retry = 0.0
        # The ids its tool calls have had: they tell one result from another for a whole session.
        self._call_ids: set[str] = set()
        # What the vendor publishes of this model's window; the host puts it in.
        self.published: Published | None = None

    async def context_window(self) -> int | None:
        """How many tokens the model takes: as the service's list of models says, or as its
        vendor publishes it. Asked once, or again a while after the service was not reached."""
        if not self._window_asked and time.monotonic() >= self._window_retry:
            try:
                answer = await self._client.with_options(
                    timeout=WINDOW_TIMEOUT_S, max_retries=0
                ).models.with_raw_response.list()
                self._window = listed(json.loads(answer.http_response.text), self._model)
                self._window_asked = True
            except openai.APIConnectionError:
                self._window_retry = time.monotonic() + WINDOW_RETRY_S
            except (openai.APIError, ValueError):
                self._window_asked = True  # it has no such list, or keeps it from this key
        if self._window is None and self.published is not None:
            self._window = await self.published()
        return self._window

    async def stream(
        self, request: LlmRequest, *, cancel: asyncio.Event
    ) -> AsyncIterator[LlmEvent]:
        calls: dict[int, _PendingCall] = {}
        usage = Usage()
        stop: StopReason = "end_turn"
        try:
            chunks = await self._client.chat.completions.create(
                model=self._model,
                messages=to_messages(request.system, request.messages),
                tools=[_tool(schema) for schema in request.tools] or omit,
                stream=True,
                stream_options={"include_usage": True},
                max_completion_tokens=self._max_tokens if self._max_tokens else omit,
                reasoning_effort=self._effort if self._effort else omit,
            )
            async with chunks:
                async for chunk in chunks:
                    if cancel.is_set():
                        return
                    if chunk.usage is not None:
                        usage = _usage(chunk.usage)
                    for choice in chunk.choices:
                        for event in _deltas(choice.delta):
                            yield event
                        if choice.delta.tool_calls:
                            # A long tool call, like a file being written, streams no text.
                            yield ProviderActivity(source="tool_call")
                        _collect(calls, choice.delta.tool_calls or ())
                        if choice.finish_reason is not None:
                            stop = _STOP_REASONS.get(choice.finish_reason, "end_turn")
        except openai.APIError as error:
            if _overflows(error):
                raise ContextOverflow(_describe(error)) from error
            if _busy(error):
                wait = (
                    retry_after_s(error.response.headers)
                    if isinstance(error, openai.APIStatusError)
                    else None
                )
                raise ProviderBusy(_describe(error), retry_after_s=wait) from error
            raise ProviderError(_describe(error)) from error
        except ValueError as error:
            raise ProviderError(f"openai: the answer cannot be read: {error}") from error
        for message in request.messages:
            self._call_ids.update(call.id for call in message.tool_calls)
        for index in sorted(calls):
            yield ToolCallReady(call=self._with_own_id(calls[index].request()))
        yield UsageReport(usage=usage)
        yield Stop(reason="tool_use" if calls and stop == "end_turn" else stop)

    def _with_own_id(self, call: ToolCallRequest) -> ToolCallRequest:
        """Some services send no ids, or count from zero in every answer. Those get one here, of
        nine letters and digits: one of them takes no other kind."""
        if not call.id or call.id in self._call_ids:
            call = call.model_copy(update={"id": uuid4().hex[:9]})
        self._call_ids.add(call.id)
        return call


def to_messages(system: str, messages: Iterable[LlmMessage]) -> list[ChatCompletionMessageParam]:
    converted: list[ChatCompletionMessageParam] = [{"role": "system", "content": system}]
    # A tool message carries text only, and the results of a turn must follow it with nothing in
    # between: the pictures they read come in a message of their own after the last of them.
    read: list[LlmImage] = []
    for message in messages:
        if message.role != "tool" and read:
            converted.append(_shown("[Shown by the tool results above]", read))
            read = []
        match message.role:
            case "user" if message.images:
                converted.append(_shown(message.content, message.images))
            case "user":
                converted.append({"role": "user", "content": message.content})
            case "tool":
                read.extend(message.images)
                converted.append(
                    {
                        "role": "tool",
                        "tool_call_id": message.tool_call_id or "",
                        "content": message.content,
                    }
                )
            case "assistant":
                if not message.content and not message.tool_calls:
                    continue
                calls: list[ChatCompletionMessageToolCallParam] = [
                    {
                        "id": call.id,
                        "type": "function",
                        "function": {"name": call.name, "arguments": json.dumps(call.args)},
                    }
                    for call in message.tool_calls
                ]
                if calls:
                    converted.append(
                        {
                            "role": "assistant",
                            "content": message.content or None,
                            "tool_calls": calls,
                        }
                    )
                else:
                    converted.append({"role": "assistant", "content": message.content})
    if read:
        converted.append(_shown("[Shown by the tool results above]", read))
    return converted


def _shown(text: str, images: Iterable[LlmImage]) -> ChatCompletionMessageParam:
    return {
        "role": "user",
        "content": [
            {"type": "text", "text": text},
            *(
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{image.media_type};base64,{image.data}"},
                }
                for image in images
            ),
        ],
    }


def _tool(schema: ToolSchema) -> ChatCompletionToolParam:
    return {
        "type": "function",
        "function": {
            "name": schema.name,
            "description": schema.description,
            "parameters": cast("dict[str, object]", schema.parameters),
        },
    }


def _deltas(delta: ChoiceDelta) -> Iterable[LlmEvent]:
    extra = delta.model_extra or {}
    for name in REASONING_FIELDS:
        reasoning = extra.get(name)
        if isinstance(reasoning, str) and reasoning:
            yield ThinkingDelta(text=reasoning)
            break
    if delta.content:
        yield TextDelta(text=delta.content)


def _collect(calls: dict[int, _PendingCall], fragments: Iterable[ChoiceDeltaToolCall]) -> None:
    for fragment in fragments:
        pending = calls.setdefault(fragment.index, _PendingCall())
        if fragment.id:
            pending.id = fragment.id
        if fragment.function is None:
            continue
        if fragment.function.name:
            pending.name = fragment.function.name
        if fragment.function.arguments:
            pending.arguments.append(fragment.function.arguments)


def _usage(usage: CompletionUsage) -> Usage:
    details = usage.prompt_tokens_details
    cached = (details.cached_tokens or 0) if details is not None else 0
    return Usage(
        input_tokens=usage.prompt_tokens - cached,
        output_tokens=usage.completion_tokens,
        cache_read_tokens=cached,
    )


# How the services that speak this API say that a conversation no longer fits: only some of them
# send OpenAI's code with it.
TOO_LONG: Final = ("context length", "context window", "available context")


def _overflows(error: openai.APIError) -> bool:
    if not isinstance(error, openai.APIStatusError) or error.status_code not in (400, 413):
        return False
    said = error.message.lower()
    return error.code == "context_length_exceeded" or any(text in said for text in TOO_LONG)


def _busy(error: openai.APIError) -> bool:
    if isinstance(error, openai.APIStatusError):
        return is_retryable_status(error.status_code)
    return isinstance(error, openai.APIConnectionError)


def _describe(error: openai.APIError) -> str:
    if isinstance(error, openai.APIStatusError):
        return f"openai {error.status_code}: {error.message}"
    if isinstance(error, openai.APIConnectionError):
        return f"openai: {no_connection(error, error.request.url.host)}"
    return f"openai: {error.message}"
