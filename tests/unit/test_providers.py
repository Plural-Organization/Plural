import asyncio
import json
from collections.abc import Callable
from typing import Any

import anthropic
import httpx2
import openai
import pytest

from plural.agent.providers.api.anthropic.adapter import (
    BINDING_BETA,
    FALLBACK_BETA,
    AnthropicProvider,
)
from plural.agent.providers.api.anthropic.adapter import to_messages as anthropic_messages
from plural.agent.providers.api.openai_compat.adapter import OpenAIProvider
from plural.agent.providers.api.openai_compat.adapter import to_messages as openai_messages
from plural.agent.providers.base import (
    ContextOverflow,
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
    TextDelta,
    ThinkingDelta,
    ToolCallReady,
    ToolCallRequest,
    ToolSchema,
    UsageReport,
)
from plural.protocol.models import Usage

type Handler = Callable[[httpx2.Request], httpx2.Response]

REQUEST = LlmRequest(
    system="be careful",
    messages=(LlmMessage(role="user", content="[Host]\nread a.txt"),),
    tools=(
        ToolSchema(
            name="read",
            description="Read a file",
            parameters={"type": "object", "properties": {"path": {"type": "string"}}},
        ),
    ),
)


class Recorder:
    def __init__(self, status: int, body: str) -> None:
        self.status = status
        self.body = body
        self.payloads: list[dict[str, Any]] = []
        self.headers: list[httpx2.Headers] = []

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.payloads.append(json.loads(request.content))
        self.headers.append(request.headers)
        return httpx2.Response(
            self.status, text=self.body, headers={"content-type": "text/event-stream"}
        )


def plain(value: object) -> Any:
    return json.loads(json.dumps(value))


def sse(*events: dict[str, Any]) -> str:
    return "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events)


def chunks(*payloads: dict[str, Any]) -> str:
    lines = [f"data: {json.dumps(p)}\n\n" for p in payloads]
    return "".join([*lines, "data: [DONE]\n\n"])


def anthropic_provider(handler: Handler, model: str = "claude-opus-5-5") -> AnthropicProvider:
    client = anthropic.AsyncAnthropic(
        api_key="test",
        max_retries=0,
        http_client=anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    return AnthropicProvider(api_key="test", model=model, client=client)


def openai_provider(handler: Handler) -> OpenAIProvider:
    client = openai.AsyncOpenAI(
        api_key="test",
        base_url="http://local.test/v1",
        max_retries=0,
        http_client=openai.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    return OpenAIProvider(api_key="test", model="qwen", client=client)


async def drain(provider: AnthropicProvider | OpenAIProvider) -> list[LlmEvent]:
    return [event async for event in provider.stream(REQUEST, cancel=asyncio.Event())]


ANTHROPIC_TOOL_TURN = sse(
    {
        "type": "message_start",
        "message": {
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "model": "claude-opus-5-5",
            "content": [],
            "stop_reason": None,
            "stop_sequence": None,
            "usage": {"input_tokens": 12, "output_tokens": 1},
        },
    },
    {
        "type": "content_block_start",
        "index": 0,
        "content_block": {"type": "thinking", "thinking": "", "signature": ""},
    },
    {
        "type": "content_block_delta",
        "index": 0,
        "delta": {"type": "thinking_delta", "thinking": "plan"},
    },
    {
        "type": "content_block_delta",
        "index": 0,
        "delta": {"type": "signature_delta", "signature": "sig"},
    },
    {"type": "content_block_stop", "index": 0},
    {"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}},
    {"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "Reading"}},
    {"type": "content_block_stop", "index": 1},
    {
        "type": "content_block_start",
        "index": 2,
        "content_block": {"type": "tool_use", "id": "toolu_1", "name": "read", "input": {}},
    },
    {
        "type": "content_block_delta",
        "index": 2,
        "delta": {"type": "input_json_delta", "partial_json": '{"path": "a.txt"}'},
    },
    {"type": "content_block_stop", "index": 2},
    {
        "type": "message_delta",
        "delta": {"stop_reason": "tool_use", "stop_sequence": None},
        "usage": {
            "input_tokens": 12,
            "output_tokens": 30,
            "cache_read_input_tokens": 400,
            "cache_creation_input_tokens": 50,
        },
    },
    {"type": "message_stop"},
)


async def test_anthropic_stream_normalizes_events() -> None:
    recorder = Recorder(200, ANTHROPIC_TOOL_TURN)
    events = await drain(anthropic_provider(recorder))

    assert [e for e in events if isinstance(e, ThinkingDelta)] == [ThinkingDelta(text="plan")]
    assert [e for e in events if isinstance(e, TextDelta)] == [TextDelta(text="Reading")]
    calls = [e.call for e in events if isinstance(e, ToolCallReady)]
    assert calls == [ToolCallRequest(id="toolu_1", name="read", args={"path": "a.txt"})]
    usage = next(e.usage for e in events if isinstance(e, UsageReport))
    assert usage == Usage(
        input_tokens=12, output_tokens=30, cache_read_tokens=400, cache_write_tokens=50
    )
    assert events[-1] == Stop(reason="tool_use")
    native = next(e.content for e in events if isinstance(e, NativeReady))
    assert native.provider == "anthropic"
    assert [b["type"] for b in native.blocks if isinstance(b, dict)] == [
        "thinking",
        "text",
        "tool_use",
    ]


async def test_anthropic_request_shape() -> None:
    recorder = Recorder(200, ANTHROPIC_TOOL_TURN)
    await drain(anthropic_provider(recorder))
    payload = recorder.payloads[0]

    assert payload["model"] == "claude-opus-5-5"
    assert payload["cache_control"] == {"type": "ephemeral"}
    assert payload["thinking"] == {
        "type": "adaptive",
        "display": "summarized",
        "block_binding": {"prefix_mismatch_behavior": "drop_block"},
    }
    assert payload["fallbacks"] == "default"
    sent = recorder.headers[0]["anthropic-beta"]
    assert FALLBACK_BETA in sent
    assert BINDING_BETA in sent
    assert payload["tools"][0]["input_schema"]["properties"] == {"path": {"type": "string"}}
    assert "temperature" not in payload
    assert recorder.headers[0]["authorization"] == "Bearer test"


@pytest.mark.parametrize("model", ["claude-haiku-4-5", "claude-haiku-4-5-20251001"])
async def test_older_haiku_does_not_request_adaptive_thinking(model: str) -> None:
    recorder = Recorder(200, ANTHROPIC_TOOL_TURN)
    client = anthropic.AsyncAnthropic(
        api_key="test",
        max_retries=0,
        http_client=anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(recorder)),
    )
    provider = AnthropicProvider(api_key="test", model=model, client=client)
    await drain(provider)
    assert "thinking" not in recorder.payloads[0]


async def test_anthropic_fallbacks_only_for_supported_models() -> None:
    recorder = Recorder(200, ANTHROPIC_TOOL_TURN)
    await drain(anthropic_provider(recorder, model="claude-haiku-5-5"))
    assert "fallbacks" not in recorder.payloads[0]
    assert FALLBACK_BETA not in recorder.headers[0]["anthropic-beta"]


async def test_a_service_that_only_speaks_the_api_gets_no_thinking_controls() -> None:
    recorder = Recorder(200, ANTHROPIC_TOOL_TURN)
    url = "https://api.minimax.io/anthropic"
    client = anthropic.AsyncAnthropic(
        api_key="test",
        base_url=url,
        max_retries=0,
        http_client=anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(recorder)),
    )
    await drain(
        AnthropicProvider(api_key="test", model="MiniMax-M2.7", base_url=url, client=client)
    )
    assert recorder.payloads[0]["thinking"] == {"type": "adaptive", "display": "summarized"}
    assert "anthropic-beta" not in recorder.headers[0]


async def test_anthropic_api_error_becomes_provider_error() -> None:
    body = json.dumps({"type": "error", "error": {"type": "overloaded_error", "message": "busy"}})
    provider = anthropic_provider(Recorder(529, body))
    with pytest.raises(ProviderError, match="anthropic 529"):
        await drain(provider)


async def test_anthropic_context_overflow_is_distinguished() -> None:
    body = json.dumps(
        {
            "type": "error",
            "error": {"type": "invalid_request_error", "message": "prompt is too long: 250000"},
        }
    )
    with pytest.raises(ContextOverflow):
        await drain(anthropic_provider(Recorder(400, body)))


def test_anthropic_replays_native_blocks_and_merges_tool_results() -> None:
    native = NativeContent(
        provider="anthropic",
        blocks=(
            {"type": "thinking", "thinking": "", "signature": "sig"},
            {"type": "tool_use", "id": "t1", "name": "ls", "input": {}},
            {"type": "tool_use", "id": "t2", "name": "ls", "input": {}},
        ),
    )
    history = [
        LlmMessage(role="user", content="hi"),
        LlmMessage(role="assistant", content="", native=native),
        LlmMessage(role="tool", content="a", tool_call_id="t1"),
        LlmMessage(role="tool", content="b", tool_call_id="t2", is_error=True),
        LlmMessage(role="user", content="also"),
    ]
    messages = plain(anthropic_messages(history))

    assert [m["role"] for m in messages] == ["user", "assistant", "user"]
    assert messages[1]["content"] == list(native.blocks)
    assert [b["type"] for b in messages[2]["content"]] == ["tool_result", "tool_result", "text"]


def test_anthropic_ignores_foreign_native_blocks() -> None:
    native = NativeContent(provider="openai", blocks=({"type": "reasoning"},))
    call = ToolCallRequest(id="t1", name="ls", args={"path": "."})
    history = [
        LlmMessage(role="user", content="hi"),
        LlmMessage(role="assistant", content="ok", tool_calls=(call,), native=native),
    ]
    messages = plain(anthropic_messages(history))

    assert messages[1]["content"] == [
        {"type": "text", "text": "ok"},
        {"type": "tool_use", "id": "t1", "name": "ls", "input": {"path": "."}},
    ]


def chunk(delta: dict[str, Any], finish: str | None = None) -> dict[str, Any]:
    return {
        "id": "c1",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": "qwen",
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
    }


OPENAI_TOOL_TURN = chunks(
    chunk({"role": "assistant", "reasoning_content": "think"}),
    chunk({"content": "Reading"}),
    chunk(
        {
            "tool_calls": [
                {
                    "index": 0,
                    "id": "call_1",
                    "type": "function",
                    "function": {"name": "read", "arguments": '{"pa'},
                }
            ]
        }
    ),
    chunk({"tool_calls": [{"index": 0, "function": {"arguments": 'th": "a.txt"}'}}]}),
    chunk(
        {"tool_calls": [{"index": 1, "id": "call_2", "function": {"name": "ls", "arguments": "{"}}]}
    ),
    chunk({}, finish="tool_calls"),
    {
        "id": "c1",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": "qwen",
        "choices": [],
        "usage": {
            "prompt_tokens": 100,
            "completion_tokens": 7,
            "total_tokens": 107,
            "prompt_tokens_details": {"cached_tokens": 60},
        },
    },
)


async def test_openai_stream_normalizes_events() -> None:
    recorder = Recorder(200, OPENAI_TOOL_TURN)
    events = await drain(openai_provider(recorder))

    assert [e for e in events if isinstance(e, ThinkingDelta)] == [ThinkingDelta(text="think")]
    assert [e for e in events if isinstance(e, TextDelta)] == [TextDelta(text="Reading")]
    calls = [e.call for e in events if isinstance(e, ToolCallReady)]
    assert calls[0] == ToolCallRequest(id="call_1", name="read", args={"path": "a.txt"})
    assert calls[1].parse_error is not None
    usage = next(e.usage for e in events if isinstance(e, UsageReport))
    assert usage == Usage(input_tokens=40, output_tokens=7, cache_read_tokens=60)
    assert events[-1] == Stop(reason="tool_use")


async def test_openai_request_shape() -> None:
    recorder = Recorder(200, OPENAI_TOOL_TURN)
    await drain(openai_provider(recorder))
    payload = recorder.payloads[0]

    assert payload["model"] == "qwen"
    assert payload["stream"] is True
    assert payload["stream_options"] == {"include_usage": True}
    assert payload["messages"][0] == {"role": "system", "content": "be careful"}
    assert payload["tools"][0]["function"]["name"] == "read"
    assert "reasoning_effort" not in payload
    assert "max_completion_tokens" not in payload


async def test_openai_api_error_becomes_provider_error() -> None:
    body = json.dumps({"error": {"message": "slow down", "type": "rate_limit"}})
    with pytest.raises(ProviderError, match="openai 429"):
        await drain(openai_provider(Recorder(429, body)))


async def test_openai_context_overflow_is_distinguished() -> None:
    body = json.dumps(
        {
            "error": {
                "message": "maximum context length exceeded",
                "type": "invalid_request_error",
                "code": "context_length_exceeded",
            }
        }
    )
    with pytest.raises(ContextOverflow):
        await drain(openai_provider(Recorder(400, body)))
    other = json.dumps({"error": {"message": "bad", "type": "invalid_request_error"}})
    with pytest.raises(ProviderError) as plain:
        await drain(openai_provider(Recorder(400, other)))
    assert not isinstance(plain.value, ContextOverflow)


@pytest.mark.parametrize(
    "body",
    [
        {"error": {"message": "This endpoint's maximum context length is 131072.", "code": 400}},
        {"object": "error", "message": "This model's maximum context length is 32768 tokens."},
        {"error": {"message": "the request exceeds the available context size", "code": 400}},
    ],
)
async def test_other_services_say_in_words_that_the_context_is_full(body: object) -> None:
    with pytest.raises(ContextOverflow):
        await drain(openai_provider(Recorder(400, json.dumps(body))))


def refusing(error: Exception) -> Handler:
    def refuse(_request: httpx2.Request) -> httpx2.Response:
        raise error

    return refuse


@pytest.mark.parametrize("make", [openai_provider, anthropic_provider])
async def test_a_service_that_is_not_there_is_named_with_the_reason(
    make: Callable[[Handler], AnthropicProvider | OpenAIProvider],
) -> None:
    with pytest.raises(ProviderBusy, match=r"no connection to \S+: nobody listens"):
        await drain(make(refusing(httpx2.ConnectError("nobody listens"))))
    # The library's own words when the system gave none.
    with pytest.raises(ProviderBusy, match=r"no connection to \S+: Request .*timed out"):
        await drain(make(refusing(httpx2.ReadTimeout(""))))


@pytest.mark.parametrize("make", [openai_provider, anthropic_provider])
async def test_an_answer_that_cannot_be_read_is_an_error_of_the_provider(
    make: Callable[[Handler], AnthropicProvider | OpenAIProvider],
) -> None:
    with pytest.raises(ProviderError, match="the answer cannot be read"):
        await drain(make(Recorder(200, "event: message_start\ndata: {oops\n\n")))


async def test_an_answer_with_nothing_in_it_is_an_error_of_the_provider() -> None:
    with pytest.raises(ProviderError, match="anthropic: the answer cannot be read"):
        await drain(anthropic_provider(Recorder(200, "")))


async def test_an_error_inside_the_stream_keeps_its_words() -> None:
    body = chunks(chunk({"content": "half"}), {"error": {"message": "the account is out of money"}})
    with pytest.raises(ProviderError, match="openai: the account is out of money"):
        await drain(openai_provider(Recorder(200, body)))


async def test_tool_calls_without_an_id_of_their_own_get_one() -> None:
    def call(index: int, given: str | None) -> dict[str, Any]:
        named = {"index": index, "function": {"name": "ls", "arguments": "{}"}}
        return named | ({"id": given} if given is not None else {})

    # The first is counted from zero again, as in the answer the conversation holds already.
    body = chunks(chunk({"tool_calls": [call(0, "call_0"), call(1, None), call(2, "call_2")]}))
    provider = openai_provider(Recorder(200, body))
    had = ToolCallRequest(id="call_0", name="ls")
    request = LlmRequest(
        system="s",
        messages=(
            LlmMessage(role="user", content="hi"),
            LlmMessage(role="assistant", content="", tool_calls=(had,)),
            LlmMessage(role="tool", content="alpha", tool_call_id="call_0"),
        ),
    )

    async def ids() -> list[str]:
        events = [event async for event in provider.stream(request, cancel=asyncio.Event())]
        return [event.call.id for event in events if isinstance(event, ToolCallReady)]

    first, second = await ids(), await ids()
    assert first[2] == "call_2"
    assert len({"call_0", *first, *second}) == 7
    assert all(len(name) == 9 and name.isalnum() for name in (*first[:2], *second))


def test_openai_messages_round_trip_tool_calls() -> None:
    call = ToolCallRequest(id="call_1", name="read", args={"path": "a.txt"})
    history = [
        LlmMessage(role="user", content="hi"),
        LlmMessage(role="assistant", content="", tool_calls=(call,)),
        LlmMessage(role="tool", content="alpha", tool_call_id="call_1"),
        LlmMessage(role="assistant", content=""),
    ]
    messages = plain(openai_messages("sys", history))

    assert [m["role"] for m in messages] == ["system", "user", "assistant", "tool"]
    assert messages[2] == {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {
                "id": "call_1",
                "type": "function",
                "function": {"name": "read", "arguments": '{"path": "a.txt"}'},
            }
        ],
    }


IMAGE = LlmImage(media_type="image/png", data="aW1n")


def test_anthropic_sends_images_before_the_prompt_text() -> None:
    messages = anthropic_messages((LlmMessage(role="user", content="look", images=(IMAGE,)),))
    assert messages == [
        {
            "role": "user",
            "content": [
                {
                    "type": "image",
                    "source": {"type": "base64", "media_type": "image/png", "data": "aW1n"},
                },
                {"type": "text", "text": "look"},
            ],
        }
    ]


def test_openai_sends_images_as_data_urls() -> None:
    messages = openai_messages("sys", (LlmMessage(role="user", content="look", images=(IMAGE,)),))
    assert messages[1] == {
        "role": "user",
        "content": [
            {"type": "text", "text": "look"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,aW1n"}},
        ],
    }


async def test_a_tool_call_being_written_counts_as_activity() -> None:
    anthropic_events = await drain(anthropic_provider(Recorder(200, ANTHROPIC_TOOL_TURN)))
    sources = {e.source for e in anthropic_events if isinstance(e, ProviderActivity)}
    assert "content_block_delta" in sources
    openai_events = await drain(openai_provider(Recorder(200, OPENAI_TOOL_TURN)))
    assert ProviderActivity(source="tool_call") in openai_events


async def test_anthropic_window_comes_from_the_models_api_once() -> None:
    asked: list[str] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        asked.append(request.url.path)
        return httpx2.Response(
            200,
            json={
                "id": "claude-opus-5-5",
                "type": "model",
                "display_name": "Claude Opus 5.5",
                "created_at": "2026-09-01T00:00:00Z",
                "lifecycle": "active",
                "max_input_tokens": 1_000_000,
            },
        )

    provider = anthropic_provider(handler)
    assert await provider.context_window() == 1_000_000
    assert await provider.context_window() == 1_000_000
    assert asked == ["/v1/models/claude-opus-5-5"]


async def test_anthropic_window_is_unknown_when_the_models_api_fails() -> None:
    provider = anthropic_provider(lambda _: httpx2.Response(404, json={"error": {}}))
    assert await provider.context_window() is None


@pytest.mark.parametrize(
    ("entry", "window"),
    [
        ({"context_length": 262_144, "top_provider": {"context_length": 131_072}}, 131_072),
        ({"context_window": 1_048_576}, 1_048_576),
        ({"max_model_len": 32_768}, 32_768),
        ({}, None),
    ],
)
async def test_openai_compatible_window_comes_from_the_list_of_models(
    entry: dict[str, object], window: int | None
) -> None:
    asked: list[str] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        asked.append(request.url.path)
        return httpx2.Response(200, json={"data": [{"id": "other"}, {"id": "qwen", **entry}]})

    provider = openai_provider(handler)
    assert await provider.context_window() == window
    assert await provider.context_window() == window
    assert asked == ["/v1/models"]


@pytest.mark.parametrize("make", [anthropic_provider, openai_provider])
async def test_a_service_that_hangs_is_not_asked_for_the_window_each_time(
    make: Callable[[Handler], AnthropicProvider | OpenAIProvider],
) -> None:
    asked = 0

    def hang(_request: httpx2.Request) -> httpx2.Response:
        nonlocal asked
        asked += 1
        raise httpx2.ReadTimeout("no answer")

    provider = make(hang)
    assert await provider.context_window() is None
    assert await provider.context_window() is None
    assert asked == 1


async def test_a_service_without_a_list_leaves_the_window_to_what_its_vendor_publishes() -> None:
    provider = openai_provider(lambda _: httpx2.Response(404, json={}))

    async def published() -> int | None:
        return 922_000

    provider.published = published
    assert await provider.context_window() == 922_000
