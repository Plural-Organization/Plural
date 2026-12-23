"""Agent CLIs that get the whole request as one prompt and answer in JSON.

None of these CLIs takes Plural's tools as its own, so each call asks for a JSON answer of text
and tool calls, the way the Claude Code provider does, and reads it back from the CLI's output.
The CLI runs in an empty folder of its own, in its read-only mode where it has one, so that its
own tools, if the model reaches for them anyway, find nothing of the workspace.

A CLI is a subclass that says how to start it (`command`) and how to read one line of its
output (`parse`); starting, streaming, cancelling and reading the answer are shared here.
"""

import asyncio
import contextlib
import json
import os
import sys
import tempfile
from abc import abstractmethod
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from typing import ClassVar, Final, cast

from plural.agent.providers.base import (
    ContextOverflow,
    LlmEvent,
    LlmImage,
    LlmMessage,
    LlmRequest,
    ProviderActivity,
    ProviderError,
    Stop,
    TextDelta,
    ToolCallReady,
    UsageReport,
)
from plural.agent.providers.cli.answer import TextFieldStream, parse_answer, tool_call
from plural.agent.providers.cli.base import CliProvider
from plural.agent.sandbox.local import kill_tree
from plural.protocol.models import Usage

INSTRUCTIONS: Final = (
    "You are the model behind Plural, an agent that runs its own tools. Continue the "
    "conversation below. You have no tools of your own: do not run commands, read files or call "
    "any tool yourself. When a tool is needed, name it in tool_calls with its JSON arguments; "
    "Plural asks for approval, runs it and sends the result in a later message. Never claim a "
    "tool ran before its result appears.\n"
    "Reply with one JSON object and nothing else, no code fence:\n"
    '{"text": "<what you say to the user>", "tool_calls": [{"name": "<tool>", "args": {}}]}\n'
    "Leave tool_calls empty when no tool is needed."
)

# How long the CLI may stay quiet before the run is told it is still working.
HEARTBEAT_S: Final = 10.0


@dataclass(frozen=True, slots=True)
class Event:
    """What one line of a CLI's output says about the answer."""

    delta: str = ""
    # A whole message, which replaces what streamed before it.
    message: str | None = None
    usage: Usage | None = None
    # One request's usage, added to the others' instead of standing for the whole answer.
    request: Usage | None = None
    # What streamed so far was the model thinking aloud before a call of its own: start again.
    restart: bool = False
    error: str | None = None


@dataclass(frozen=True, slots=True)
class Call:
    argv: list[str]
    stdin: bytes | None = None


# The prompt line for CLIs that read the request itself from stdin.
ASK: Final = "Answer the request above as instructed."


def _argument_limit() -> int:
    """How long one argument of a command may be. Linux caps each at 128 KiB, macOS all of them
    with the environment at `ARG_MAX`, and Windows the whole line at 32,767 characters."""
    try:
        total = os.sysconf("SC_ARG_MAX")
    except (AttributeError, ValueError, OSError):
        return 30_000
    limit = total - 128 * 1024
    return min(limit, 127 * 1024) if sys.platform.startswith("linux") else limit


ARGUMENT_LIMIT: Final = _argument_limit()
# The same in tokens, four bytes each as everywhere here.
ARGUMENT_WINDOW: Final = ARGUMENT_LIMIT // 4


def _argument_size(text: str) -> int:
    if sys.platform == "win32":
        # The line counts characters, and every quote and what escapes one is escaped in it.
        return len(text) + text.count('"') + text.count("\\")
    return len(text.encode())


def conversation_key(request: LlmRequest) -> str:
    """A conversation's identity: its system prompt, its tools and its first message. Requests
    with the same key continue one another; a compaction, a sub-agent or a side question has a
    key of its own."""
    first = request.messages[0].model_dump_json(exclude={"images"}) if request.messages else ""
    tools = json.dumps([tool.model_dump(mode="json") for tool in request.tools])
    return sha256(f"{request.system}\0{tools}\0{first}".encode()).hexdigest()


# A piece of a prompt: its text, or an image that goes between two pieces of text.
Part = str | LlmImage


def continuation_parts(messages: Sequence[LlmMessage], *, shown: int | None = None) -> list[Part]:
    """The messages that came since the model's last answer, for a CLI that kept the rest, in
    pieces. With `shown`, the count of images the session was sent
    before, each image follows the message it belongs to; without it, a note stands for it."""
    parts: list[Part] = ["<conversation_continues>"]
    parts += _messages(messages, shown)
    parts.append("</conversation_continues>")
    parts.append("Reply with one JSON object as before: text and tool_calls.")
    return parts


def _messages(messages: Sequence[LlmMessage], shown: int | None) -> list[Part]:
    parts: list[Part] = []
    count = shown or 0
    for message in messages:
        dumped = message.model_dump(mode="json", exclude_none=True, exclude={"images"})
        if message.images and shown is None:
            dumped["images"] = f"{len(message.images)} image(s) not shown to this model"
        labels = [f"image {count + n}" for n in range(1, len(message.images) + 1)]
        if shown is not None and labels:
            dumped["images"] = labels
        parts.append(json.dumps(dumped, ensure_ascii=False))
        if shown is not None:
            for label, image in zip(labels, message.images, strict=True):
                parts += [f"[{label}]", image]
            count += len(labels)
    return parts


def prompt_text(request: LlmRequest) -> str:
    """The whole request as one prompt: instructions, system prompt, tools, then each message."""
    return join_text(prompt_parts(request))


def prompt_parts(request: LlmRequest, *, images: bool = False) -> list[Part]:
    """`prompt_text` in pieces; with `images`, each image follows the message it belongs to."""
    tools = [tool.model_dump(mode="json") for tool in request.tools]
    parts: list[Part] = [
        INSTRUCTIONS,
        f"<system>\n{request.system}\n</system>",
        "<tools>\n" + json.dumps(tools, ensure_ascii=False) + "\n</tools>",
        "<conversation>",
    ]
    parts += _messages(request.messages, 0 if images else None)
    parts.append("</conversation>")
    return parts


def join_text(parts: Sequence[Part]) -> str:
    return "\n".join(part for part in parts if isinstance(part, str))


def image_count(parts: Sequence[Part]) -> int:
    return sum(isinstance(part, LlmImage) for part in parts)


def as_dict(value: object) -> dict[str, object] | None:
    return cast("dict[str, object]", value) if isinstance(value, dict) else None


def int_of(data: dict[str, object] | None, *keys: str) -> int:
    for key in keys:
        value = data.get(key) if data is not None else None
        if isinstance(value, int):
            return value
    return 0


async def _send(process: asyncio.subprocess.Process, prompt: bytes | None) -> None:
    if process.stdin is None or prompt is None:
        return
    with contextlib.suppress(BrokenPipeError, ConnectionResetError):
        process.stdin.write(prompt)
        await process.stdin.drain()
    process.stdin.close()


class PromptCliProvider(CliProvider):
    """A CLI run once per request in an empty folder, its JSON answer read from its output."""

    # The prompt is text only: an image is a note that it was not shown.
    supports_images: ClassVar[bool] = False
    # The whole prompt is one argument of the command, so the system says how long it may be.
    prompt_in_argument: ClassVar[bool] = False

    async def context_window(self) -> int | None:
        told = await super().context_window()
        return min(told, ARGUMENT_WINDOW) if told and self.prompt_in_argument else told

    @abstractmethod
    def command(self, prompt: str, run_dir: Path) -> Call:
        """The arguments after the binary, and what goes to stdin, for one request."""

    @abstractmethod
    def parse(self, event: dict[str, object]) -> Event | None:
        """What one JSON line of the CLI's output says about the answer, if anything."""

    def model_flag(self, flag: str) -> list[str]:
        return [flag, self._model] if self._model else []

    def environment(self) -> dict[str, str]:
        """Variables the CLI gets on top of the host's own."""
        return {}

    async def stream(
        self, request: LlmRequest, *, cancel: asyncio.Event
    ) -> AsyncIterator[LlmEvent]:
        with tempfile.TemporaryDirectory(prefix="plural-cli-") as folder:
            run_dir = Path(folder)
            prompt = prompt_text(request)
            if self.prompt_in_argument and (size := _argument_size(prompt)) > ARGUMENT_LIMIT:
                raise ContextOverflow(
                    f"{self.label} takes its prompt as one argument, which may be "
                    f"{ARGUMENT_LIMIT:,} bytes on this system; this one is {size:,}"
                )
            call = self.command(prompt, run_dir)
            async for event in self._run(request, call, run_dir, cancel):
                yield event

    async def _run(
        self, request: LlmRequest, call: Call, run_dir: Path, cancel: asyncio.Event
    ) -> AsyncIterator[LlmEvent]:
        try:
            process = await asyncio.create_subprocess_exec(
                *self._cli,
                *call.argv,
                cwd=run_dir,
                stdin=asyncio.subprocess.PIPE
                if call.stdin is not None
                else asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                limit=16 * 1024 * 1024,
                # Some start the real program as a child: all of it ends with a Stop.
                start_new_session=True,
                env={**os.environ, "NO_COLOR": "1", "CI": "1", **self.environment()},
            )
        except OSError as failure:
            raise ProviderError(f"Could not start {self.label}: {failure}") from failure
        assert process.stdout is not None
        assert process.stderr is not None
        # Beside the reading, so a CLI that takes its time over a long prompt can be stopped, and
        # one that ends without reading it is asked why.
        writer = asyncio.create_task(_send(process, call.stdin))
        stderr_reader = asyncio.create_task(process.stderr.read())
        stopping = asyncio.create_task(cancel.wait())
        text_stream = TextFieldStream()
        streamed = ""
        deltas = ""
        message: str | None = None
        loose: list[str] = []
        usage: Usage | None = None
        # Requests reported one by one: their sum, and the last one, whose prompt is the context.
        spent: Usage | None = None
        last: Usage | None = None
        error: str | None = None
        ended = False
        try:
            while True:
                line_reader = asyncio.create_task(process.stdout.readline())
                while True:
                    done, _ = await asyncio.wait(
                        {line_reader, stopping},
                        timeout=HEARTBEAT_S,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if done:
                        break
                    yield ProviderActivity(source="waiting")
                if stopping in done:
                    line_reader.cancel()
                    await asyncio.gather(line_reader, return_exceptions=True)
                    return
                line = await line_reader
                if not line:
                    break
                yield ProviderActivity(source=self.adapter)
                try:
                    decoded: object = json.loads(line)
                except (ValueError, UnicodeDecodeError):
                    loose.append(line.decode(errors="replace"))
                    continue
                event = (
                    self.parse(cast("dict[str, object]", decoded))
                    if isinstance(decoded, dict)
                    else None
                )
                if event is None:
                    continue
                if event.restart:
                    deltas = ""
                    text_stream = TextFieldStream()
                if event.delta:
                    deltas += event.delta
                    text = text_stream.feed(event.delta)
                    if text:
                        streamed += text
                        yield TextDelta(text=text)
                if event.message is not None:
                    message = event.message
                usage = event.usage or usage
                if event.request is not None:
                    spent = event.request if spent is None else spent + event.request
                    last = event.request
                error = event.error or error
            await process.wait()
            ended = True
        finally:
            stopping.cancel()
            writer.cancel()
            if not ended:
                kill_tree(process.pid, force=True)
                await process.wait()
            await asyncio.gather(stderr_reader, stopping, writer, return_exceptions=True)
        if cancel.is_set():
            return
        raw = message if message is not None else deltas or "".join(loose)
        stderr = stderr_reader.result().decode(errors="replace").strip()
        if error or (process.returncode != 0 and not raw.strip()):
            detail = error or stderr[-300:] or f"exit code {process.returncode}"
            raise ProviderError(f"{self.label}: {detail}. If signed out: {self.login}.")
        if not raw.strip():
            # An empty answer is a CLI whose output Plural could not read, not a model with
            # nothing to say: passing it on would end the run as if the work were done.
            raise ProviderError(f"{self.label} gave no answer Plural could read.")
        answer = parse_answer(raw)
        text, calls = answer if answer is not None else (raw.strip(), [])
        remaining = (
            text[len(streamed) :] if text.startswith(streamed) else ("" if streamed else text)
        )
        if remaining:
            yield TextDelta(text=remaining)
        for name, args in calls:
            # A tool Plural lacks comes back to the model as the call's error.
            yield ToolCallReady(call=tool_call({"name": name, "args": args}))
        if spent is not None:
            yield UsageReport(usage=spent, last=last)
        elif usage is not None:
            yield UsageReport(usage=usage)
        yield Stop(reason="tool_use" if calls else "end_turn")
