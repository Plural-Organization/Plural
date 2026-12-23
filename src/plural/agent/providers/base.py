import asyncio
from collections.abc import AsyncIterator, Mapping
from typing import Final, Literal, Protocol

from pydantic import Field, JsonValue

from plural.protocol.models import Model, Usage


class ToolCallRequest(Model):
    id: str
    name: str
    args: dict[str, JsonValue] = Field(default_factory=dict[str, JsonValue])
    parse_error: str | None = None


class NativeContent(Model):
    provider: str
    blocks: tuple[JsonValue, ...]


class ToolSchema(Model):
    name: str
    description: str
    parameters: dict[str, JsonValue]


ImageType = Literal["image/png", "image/jpeg", "image/gif", "image/webp"]
DocumentType = Literal["application/pdf"]
PDF: Final[DocumentType] = "application/pdf"


class LlmImage(Model):
    """A picture, or a PDF for a model that reads documents, sent beside a message's text."""

    media_type: ImageType | DocumentType
    data: str

    @property
    def document(self) -> bool:
        return self.media_type == PDF


class LlmMessage(Model):
    role: Literal["user", "assistant", "tool"]
    content: str
    images: tuple[LlmImage, ...] = ()
    tool_calls: tuple[ToolCallRequest, ...] = ()
    tool_call_id: str | None = None
    is_error: bool = False
    native: NativeContent | None = None


class LlmRequest(Model):
    system: str
    messages: tuple[LlmMessage, ...]
    tools: tuple[ToolSchema, ...] = ()


StopReason = Literal["end_turn", "tool_use", "max_tokens", "refusal"]

Effort = Literal["low", "medium", "high", "xhigh", "max"]


class TextDelta(Model):
    kind: Literal["text_delta"] = "text_delta"
    text: str


class ThinkingDelta(Model):
    kind: Literal["thinking_delta"] = "thinking_delta"
    text: str


class ProviderActivity(Model):
    """Real provider progress that does not contain user-visible content."""

    kind: Literal["activity"] = "activity"
    source: str


class ToolCallReady(Model):
    kind: Literal["tool_call"] = "tool_call"
    call: ToolCallRequest


class NativeReady(Model):
    kind: Literal["native"] = "native"
    content: NativeContent


class UsageReport(Model):
    kind: Literal["usage"] = "usage"
    usage: Usage
    # The last request's own usage, when `usage` sums several requests made for one answer;
    # its prompt is the context the conversation now fills.
    last: Usage | None = None


class Stop(Model):
    kind: Literal["stop"] = "stop"
    reason: StopReason = "end_turn"


LlmEvent = (
    TextDelta | ThinkingDelta | ProviderActivity | ToolCallReady | NativeReady | UsageReport | Stop
)


class ProviderError(Exception):
    pass


class ContextOverflow(ProviderError):
    pass


class ProviderBusy(ProviderError):
    """The provider is overloaded or limits the rate; `retry_after_s` is the wait it asked for."""

    def __init__(self, message: str, *, retry_after_s: float | None = None) -> None:
        super().__init__(message)
        self.retry_after_s = retry_after_s


def retry_after_s(headers: Mapping[str, str]) -> float | None:
    """The wait a provider asked for in `retry-after-ms` or `retry-after`, in seconds. A date, as
    HTTP also allows there, is not read: no provider here sends one."""
    for name, scale in (("retry-after-ms", 0.001), ("retry-after", 1.0)):
        raw = headers.get(name)
        if raw is None:
            continue
        try:
            wait = float(raw) * scale
        except ValueError:
            continue
        if wait >= 0:
            return wait
    return None


def whole(text: str) -> str:
    """Text in whole characters: two halves of an emoji that arrived apart are joined, and half of
    one that stands alone is replaced. Text with a half in it can be neither stored nor sent."""
    try:
        text.encode()
    except UnicodeEncodeError:
        return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")
    return text


def no_connection(error: Exception, host: str) -> str:
    """Why a service was not reached, in the words of what tried: a refused port, a name nobody
    knows, a certificate, a line cut in the middle of an answer."""
    why = str(error.__cause__ or "").strip() or str(error)
    return f"no connection to {host}: {why}"


RETRYABLE_STATUS: Final = frozenset({408, 409, 429})


def is_retryable_status(status: int) -> bool:
    return status in RETRYABLE_STATUS or status >= 500


class LLMProvider(Protocol):
    def stream(self, request: LlmRequest, *, cancel: asyncio.Event) -> AsyncIterator[LlmEvent]: ...
