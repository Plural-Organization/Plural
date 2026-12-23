import asyncio
import json
import os
import sys
from pathlib import Path

import pytest
from tests.system_env import unix_only

from plural.agent.providers.base import (
    ContextOverflow,
    LlmImage,
    LlmMessage,
    LlmRequest,
    ProviderError,
    Stop,
    TextDelta,
    ToolCallReady,
    ToolSchema,
    UsageReport,
)
from plural.agent.providers.cli import CLI_PROVIDERS, PRESETS, prompt_cli
from plural.agent.providers.cli import grok as grok_module
from plural.agent.providers.cli.answer import TextFieldStream, parse_answer, tool_call
from plural.agent.providers.cli.copilot import CopilotCliProvider
from plural.agent.providers.cli.gemini import GeminiCliProvider
from plural.agent.providers.cli.grok import GrokCliProvider
from plural.agent.providers.cli.opencode import OpencodeCliProvider
from plural.agent.providers.cli.prompt_cli import Event
from plural.agent.providers.cli.qwen import QwenCliProvider
from plural.agent.providers.preset import CLI_ADAPTERS

pytestmark = unix_only


ANSWER = json.dumps(
    {"text": "Reading it.", "tool_calls": [{"name": "read", "args": {"path": "a"}}]}
)
REQUEST = LlmRequest(
    system="Be careful.",
    messages=(LlmMessage(role="user", content="Read a"),),
    tools=(ToolSchema(name="read", description="Read a file", parameters={"type": "object"}),),
)


def fake_cli(tmp_path: Path, lines: list[dict[str, object]], *, exit_code: int = 0) -> Path:
    """A CLI that records how it was called, then prints these JSON lines."""
    script = tmp_path / "fake-cli"
    record = tmp_path / "call.json"
    script.write_text(
        f"#!{sys.executable}\n"
        "import json, os, sys\n"
        "stdin = '' if sys.stdin.isatty() else sys.stdin.read()\n"
        f"json.dump({{'argv': sys.argv[1:], 'stdin': stdin, 'cwd': os.getcwd()}}, "
        f"open({str(record)!r}, 'w'))\n"
        f"for line in json.loads({json.dumps(lines)!r}):\n"
        "    print(json.dumps(line), flush=True)\n"
        f"sys.exit({exit_code})\n"
    )
    script.chmod(0o755)
    return script


async def run(provider: object, request: LlmRequest = REQUEST) -> list[object]:
    assert hasattr(provider, "stream")
    return [event async for event in provider.stream(request, cancel=asyncio.Event())]  # type: ignore[attr-defined]


def test_every_cli_has_a_preset_install_and_sign_in() -> None:
    assert {preset.adapter for preset in PRESETS} == set(CLI_PROVIDERS)
    assert set(CLI_PROVIDERS) == set(CLI_ADAPTERS)
    for adapter, provider in CLI_PROVIDERS.items():
        assert provider.adapter == adapter
        assert provider.label
        assert provider.binary
        assert provider.login


def test_an_answer_is_found_in_a_fence_or_after_a_sentence() -> None:
    fenced = f"Sure.\n```json\n{ANSWER}\n```"
    assert parse_answer(fenced) == ("Reading it.", [("read", {"path": "a"})])
    assert parse_answer("no json here") is None
    assert parse_answer('{"other": 1}') is None


def test_an_emoji_cut_in_the_middle_of_its_escape_does_not_stop_the_text() -> None:
    raw = r'{"text": "hi \ud83d\ude00 there \ud83d, bye"}'
    for size in range(1, 14):
        stream = TextFieldStream()
        pieces = [stream.feed(raw[at : at + size]) for at in range(0, len(raw), size)]
        assert "".join(pieces) == "hi \U0001f600 there \ud83d, bye"
        assert not any(piece.endswith("\ud83d") for piece in pieces)


async def test_copilot_streams_the_text_and_returns_the_tool_call(tmp_path: Path) -> None:
    half = len(ANSWER) // 2
    cli = fake_cli(
        tmp_path,
        [
            {"type": "assistant.message_delta", "data": {"deltaContent": ANSWER[:half]}},
            {"type": "assistant.message_delta", "data": {"deltaContent": ANSWER[half:]}},
            {"type": "assistant.message", "data": {"content": ANSWER}},
            {"type": "result", "exitCode": 0},
        ],
    )
    events = await run(CopilotCliProvider(model="gpt-5", workspace=tmp_path, cli=str(cli)))
    assert "".join(e.text for e in events if isinstance(e, TextDelta)) == "Reading it."
    calls = [e.call for e in events if isinstance(e, ToolCallReady)]
    assert [(c.name, c.args) for c in calls] == [("read", {"path": "a"})]
    assert events[-1] == Stop(reason="tool_use")
    sent = json.loads((tmp_path / "call.json").read_text())
    argv = sent["argv"]
    assert argv[argv.index("--model") + 1] == "gpt-5"
    assert argv[argv.index("--available-tools") + 1] == ""
    assert "Be careful." in argv[argv.index("-p") + 1]
    # The CLI's own tools see an empty folder, not the workspace.
    assert not sent["cwd"].startswith(str(tmp_path))


async def test_qwen_gets_the_request_on_stdin_and_reports_usage(tmp_path: Path) -> None:
    cli = fake_cli(
        tmp_path,
        [
            {"type": "assistant", "message": {"content": [{"type": "text", "text": ANSWER}]}},
            {
                "type": "result",
                "result": ANSWER,
                "usage": {"input_tokens": 10, "cache_read_input_tokens": 90, "output_tokens": 5},
            },
        ],
    )
    events = await run(QwenCliProvider(workspace=tmp_path, cli=str(cli)))
    usage = next(e for e in events if isinstance(e, UsageReport)).usage
    assert usage.prompt_tokens == 100
    sent = json.loads((tmp_path / "call.json").read_text())
    assert "Read a" in sent["stdin"]
    assert "--model" not in sent["argv"]
    assert "-m" not in sent["argv"]


async def test_a_plain_reply_without_json_is_the_text(tmp_path: Path) -> None:
    cli = fake_cli(tmp_path, [{"type": "message", "role": "assistant", "content": "hello"}])
    events = await run(GeminiCliProvider(workspace=tmp_path, cli=str(cli)))
    assert "".join(e.text for e in events if isinstance(e, TextDelta)) == "hello"
    assert events[-1] == Stop(reason="end_turn")


async def test_a_cli_error_names_how_to_sign_in(tmp_path: Path) -> None:
    cli = fake_cli(tmp_path, [{"type": "error", "error": {"name": "AuthError"}}], exit_code=1)
    with pytest.raises(ProviderError, match="opencode auth login"):
        await run(OpencodeCliProvider(workspace=tmp_path, cli=str(cli)))


def shell_cli(tmp_path: Path, script: str) -> str:
    cli = tmp_path / "cli"
    cli.write_text(f"#!/bin/sh\n{script}\n")
    cli.chmod(0o755)
    return str(cli)


LONG = LlmRequest(system="s", messages=(LlmMessage(role="user", content="x" * 1_000_000),))


@pytest.mark.parametrize("launcher", ["wait", "exit 0"])
async def test_stop_ends_the_program_a_cli_starts(tmp_path: Path, launcher: str) -> None:
    started = tmp_path / "started"
    # As CLIs that start themselves again: the child holds the output.
    script = f"sleep 30 &\necho $! > {started}.new\nmv {started}.new {started}\n{launcher}"
    provider = GeminiCliProvider(workspace=tmp_path, cli=shell_cli(tmp_path, script))
    cancel = asyncio.Event()

    async def answer() -> list[object]:
        return [event async for event in provider.stream(LONG, cancel=cancel)]

    call = asyncio.create_task(answer())
    while not started.exists():
        await asyncio.sleep(0.02)
    await asyncio.sleep(0.1)
    cancel.set()
    # The prompt it never read is no reason to wait either.
    await asyncio.wait_for(call, timeout=2)
    child = int(started.read_text())
    for _ in range(100):
        try:
            os.kill(child, 0)
        except ProcessLookupError:
            break
        await asyncio.sleep(0.02)
    else:
        pytest.fail("the program goes on")


async def test_a_prompt_too_long_for_one_argument_asks_for_a_summary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(prompt_cli, "ARGUMENT_LIMIT", 100_000)
    cli = fake_cli(tmp_path, [{"type": "message", "role": "assistant", "content": "hello"}])
    for adapter in ("copilot_cli", "cursor_cli", "kimi_cli", "opencode_cli"):
        provider = CLI_PROVIDERS[adapter](model="m", workspace=tmp_path, cli=str(cli))
        with pytest.raises(ContextOverflow, match="one argument"):
            await run(provider, LONG)
        # What the model takes counts for no more than what can be sent to it.
        provider.windows.learn(f"{adapter}:m", 10_000_000)
        assert await provider.context_window() == prompt_cli.ARGUMENT_WINDOW
        provider.windows.learn(f"{adapter}:m", 5_000)
        assert await provider.context_window() == 5_000
    # On stdin it may be as long as it is.
    await run(GeminiCliProvider(workspace=tmp_path, cli=str(cli)), LONG)


async def test_a_cli_that_ends_without_reading_the_prompt_says_why(tmp_path: Path) -> None:
    cli = shell_cli(tmp_path, "echo 'unknown option --approval-mode' >&2; exit 1")
    with pytest.raises(ProviderError, match="unknown option --approval-mode"):
        await run(GeminiCliProvider(workspace=tmp_path, cli=cli), LONG)


async def test_a_tool_plural_does_not_have_goes_back_to_the_model(tmp_path: Path) -> None:
    # The run tells the model the tool does not exist, so it can try again; it does not end.
    answer = json.dumps({"text": "", "tool_calls": [{"name": "shell", "args": {}}]})
    cli = fake_cli(tmp_path, [{"type": "assistant.message", "data": {"content": answer}}])
    events = await run(CopilotCliProvider(workspace=tmp_path, cli=str(cli)))
    (call,) = [event.call for event in events if isinstance(event, ToolCallReady)]
    assert call.name == "shell"


async def test_opencode_is_started_with_its_own_tools_denied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # What the person has set for their own use of it does not count here.
    monkeypatch.setenv("OPENCODE_PERMISSION", '{"*":"allow"}')
    seen = tmp_path / "seen"
    cli = tmp_path / "opencode"
    cli.write_text(f'#!/bin/sh\nprintf %s "$OPENCODE_PERMISSION" > {seen}\n')
    cli.chmod(0o755)
    with pytest.raises(ProviderError):
        await run(OpencodeCliProvider(workspace=tmp_path, cli=str(cli)))
    assert json.loads(seen.read_text()) == {"*": "deny"}


def test_opencode_counts_the_cached_prompt_apart() -> None:
    provider = OpencodeCliProvider(workspace=Path(), cli=sys.executable)
    event = provider.parse(
        {
            "type": "step_finish",
            "part": {"tokens": {"input": 7, "output": 3, "cache": {"read": 40, "write": 2}}},
        }
    )
    assert event is not None
    assert event.usage is not None
    assert (event.usage.input_tokens, event.usage.cache_read_tokens) == (7, 40)
    assert provider.parse({"type": "text", "part": {"text": "hi"}}) == Event(message="hi")


def test_a_bad_tool_call_becomes_an_error_for_the_model() -> None:
    assert tool_call({"name": "read", "args": '{"path": "a"}'}).args == {"path": "a"}
    assert tool_call({"name": "read", "args": {"path": "a"}}).args == {"path": "a"}
    broken = tool_call({"name": "read", "args": "{'path': 'a'"})
    assert broken.parse_error is not None
    assert broken.parse_error.startswith("args are not valid JSON")
    assert tool_call({"name": "read", "args": "[1]"}).parse_error == "args must be a JSON object"
    assert tool_call("nonsense").parse_error == "a tool call is an object"


async def test_grok_streams_its_answer_and_adds_up_each_request(tmp_path: Path) -> None:
    half = len(ANSWER) // 2
    usage = {"input_tokens": 1000, "cache_read_input_tokens": 800, "output_tokens": 20}
    cli = fake_cli(
        tmp_path,
        [
            {"type": "text", "data": "Let me look around first."},
            {"type": "usage", "usage": usage},
            {"type": "tool_call", "toolName": "list_dir"},
            {"type": "text", "data": ANSWER[:half]},
            {"type": "text", "data": ANSWER[half:]},
            {"type": "usage", "usage": {**usage, "input_tokens": 1500}},
        ],
    )
    events = await run(GrokCliProvider(workspace=tmp_path, cli=str(cli)))
    assert "".join(e.text for e in events if isinstance(e, TextDelta)) == "Reading it."
    assert [e.call.name for e in events if isinstance(e, ToolCallReady)] == ["read"]
    report = next(e for e in events if isinstance(e, UsageReport))
    # Grok's input tokens leave the cached part out.
    assert report.usage.prompt_tokens == 1800 + 2300
    assert report.usage.cache_read_tokens == 1600
    assert report.last is not None
    assert report.last.prompt_tokens == 2300


def _read(path: str) -> str:
    return Path(path).read_text()


def _grok_call(tmp_path: Path) -> tuple[list[str], list[dict[str, str]] | None]:
    argv = json.loads((tmp_path / "call.json").read_text())["argv"]
    if "--prompt-json" not in argv:
        return argv, None
    return argv, json.loads(argv[argv.index("--prompt-json") + 1])


async def test_grok_sends_each_image_once_after_its_message(tmp_path: Path) -> None:
    cli = fake_cli(tmp_path, [{"type": "text", "data": ANSWER}])
    grok = GrokCliProvider(workspace=tmp_path, cli=str(cli))
    red, blue = (
        LlmImage(media_type="image/png", data="UkVE"),
        LlmImage(media_type="image/jpeg", data="QkxVRQ=="),
    )
    first = REQUEST.model_copy(
        update={"messages": (LlmMessage(role="user", content="What is this?", images=(red,)),)}
    )
    try:
        # The first request: the whole prompt as content blocks, the image after its message.
        await run(grok, first)
        argv, blocks = _grok_call(tmp_path)
        assert "--prompt-file" not in argv
        assert "--session-id" in argv
        assert blocks is not None
        assert [block["type"] for block in blocks] == ["text", "image", "text"]
        assert "Be careful." in blocks[0]["text"]
        assert '"images": ["image 1"]' in blocks[0]["text"]
        assert blocks[0]["text"].endswith("[image 1]")
        assert blocks[1] == {"type": "image", "data": "UkVE", "mimeType": "image/png"}

        # A continuation without an image: plain text, and the first image is not sent again.
        second = first.model_copy(
            update={
                "messages": (
                    *first.messages,
                    LlmMessage(role="assistant", content="A red square."),
                    LlmMessage(role="user", content="And the shade?"),
                )
            }
        )
        await run(grok, second)
        argv, blocks = _grok_call(tmp_path)
        assert blocks is None
        assert "--resume" in argv
        assert "--prompt-file" in argv

        # A continuation with a new image: only that one, and its label goes on.
        third = second.model_copy(
            update={
                "messages": (
                    *second.messages,
                    LlmMessage(role="assistant", content="Bright red."),
                    LlmMessage(role="user", content="Now this one.", images=(blue,)),
                )
            }
        )
        await run(grok, third)
        argv, blocks = _grok_call(tmp_path)
        assert "--resume" in argv
        assert blocks is not None
        images = [block for block in blocks if block["type"] == "image"]
        assert images == [{"type": "image", "data": "QkxVRQ==", "mimeType": "image/jpeg"}]
        assert "<conversation_continues>" in blocks[0]["text"]
        assert '"images": ["image 2"]' in blocks[0]["text"]
        assert "What is this?" not in blocks[0]["text"]
    finally:
        await grok.close()


async def test_grok_notes_an_image_too_long_for_its_argument(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(grok_module, "PROMPT_JSON_LIMIT", 100)
    cli = fake_cli(tmp_path, [{"type": "text", "data": ANSWER}])
    grok = GrokCliProvider(workspace=tmp_path, cli=str(cli))
    image = LlmImage(media_type="image/png", data="UkVE" * 100)
    request = REQUEST.model_copy(
        update={"messages": (LlmMessage(role="user", content="Look", images=(image,)),)}
    )
    try:
        await run(grok, request)
        argv, blocks = _grok_call(tmp_path)
        assert blocks is None
        prompt = _read(argv[argv.index("--prompt-file") + 1])
        assert "1 image(s) not shown to this model" in prompt
    finally:
        await grok.close()


async def test_a_text_only_cli_notes_an_image_it_cannot_show(tmp_path: Path) -> None:
    cli = fake_cli(tmp_path, [{"type": "result", "result": ANSWER}])
    image = LlmImage(media_type="image/png", data="UkVE")
    request = REQUEST.model_copy(
        update={"messages": (LlmMessage(role="user", content="Look", images=(image,)),)}
    )
    qwen = QwenCliProvider(workspace=tmp_path, cli=str(cli))
    assert not qwen.supports_images
    assert GrokCliProvider.supports_images
    await run(qwen, request)
    stdin = json.loads((tmp_path / "call.json").read_text())["stdin"]
    assert "1 image(s) not shown to this model" in stdin
    assert "UkVE" not in stdin


async def test_a_cli_that_says_nothing_is_an_error_not_an_answer(tmp_path: Path) -> None:
    cli = fake_cli(tmp_path, [{"type": "something_unknown"}])
    with pytest.raises(ProviderError, match="no answer"):
        await run(GrokCliProvider(workspace=tmp_path, cli=str(cli)))
