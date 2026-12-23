import asyncio
from collections.abc import Sequence
from pathlib import Path

import pytest
from tests.doubles import STALL, FakeProvider, ScriptedProvider, reply, use_tool
from tests.loop_support import StubGate, collect, make_loop, turn

from plural.agent.context.compaction import (
    IN_PLACE_PROMPT,
    SUMMARY_PROMPT,
    SUMMARY_SYSTEM,
    extract_summary,
)
from plural.agent.context.meter import estimate_tokens
from plural.agent.loop.events import AgentEvent, Compacted, Compacting, MessageEnd, RunEnd
from plural.agent.loop.hooks import NoHooks
from plural.agent.loop.loop import FALLBACK_WINDOW, AgentLoop, LoopLimits
from plural.agent.loop.messages import (
    AssistantTurn,
    Message,
    SummaryTurn,
    ToolResultTurn,
    UserTurn,
    summary_message,
)
from plural.agent.providers.base import (
    ContextOverflow,
    LlmEvent,
    LLMProvider,
    NativeContent,
    Stop,
    TextDelta,
    ToolCallRequest,
    UsageReport,
)
from plural.protocol.models import RunEndReason, Usage

LIMITS = LoopLimits(context_window=1000, compact_reserve=500)


def used(events: tuple[LlmEvent, ...], tokens: int) -> tuple[LlmEvent, ...]:
    return (UsageReport(usage=Usage(input_tokens=tokens)), *events)


def build(tmp_path: Path, provider: LLMProvider) -> AgentLoop:
    return make_loop(tmp_path, provider, StubGate(), LIMITS)


def compacted(events: list[AgentEvent]) -> list[Compacted]:
    return [e for e in events if isinstance(e, Compacted)]


def last(events: list[AgentEvent]) -> RunEnd:
    end = events[-1]
    assert isinstance(end, RunEnd)
    return end


def test_summary_is_extracted_from_its_tags() -> None:
    assert extract_summary("noise <summary>\n goals \n</summary> tail") == "goals"
    # A reply without the tag is the model answering the room, never a summary.
    assert extract_summary("  plain text ") == ""


async def test_small_prompts_are_never_compacted(tmp_path: Path) -> None:
    provider = FakeProvider([used(use_tool("ls", "c1", path="."), 100), reply("done")])
    events = await collect(build(tmp_path, provider), turn("go"))
    assert compacted(events) == []
    assert len(provider.requests) == 2


async def test_large_prompt_is_summarized_between_tool_rounds(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            used(use_tool("ls", "c1", path="."), 900),
            reply("<summary>listed the workspace</summary>"),
            reply("finished"),
        ]
    )
    loop = build(tmp_path, provider)
    events = await collect(loop, turn("go"))

    [event] = compacted(events)
    assert event.summary == "listed the workspace"
    # The reported 900, plus an estimate of the tool round that came after it.
    assert 900 < event.tokens_before < 950
    assert last(events).reason is RunEndReason.STOP

    working, summarizing, resumed = provider.requests
    # The summary is asked for at the end of the agent's own request, so it reads the cache.
    assert (summarizing.system, summarizing.tools) == (working.system, working.tools)
    assert summarizing.messages[: len(working.messages)] == working.messages
    assert summarizing.messages[-1].content == IN_PLACE_PROMPT
    assert any(m.role == "tool" for m in summarizing.messages)

    assert [m.role for m in resumed.messages] == ["user", "user"]
    assert resumed.messages[0].content == summary_message("listed the workspace")
    assert "go" in resumed.messages[1].content
    assert isinstance(loop.conversation[0], SummaryTurn)
    assert not any(isinstance(m, ToolResultTurn) for m in loop.conversation[:2])


async def test_a_summary_that_calls_tools_is_discarded(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            used(use_tool("ls", "c1", path="."), 900),
            use_tool("ls", "c2", path="."),
            use_tool("ls", "c3", path="."),
            reply("fine"),
        ]
    )
    loop = build(tmp_path, provider)
    events = await collect(loop, turn("go"))

    assert compacted(events) == []
    assert last(events).reason is RunEndReason.STOP
    # Asked at the conversation's end, then on its own: neither may call tools.
    assert len(provider.requests) == 4
    assert not isinstance(loop.conversation[0], SummaryTurn)


async def test_a_failed_compaction_is_not_retried_every_turn(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            used(use_tool("ls", "c1", path="."), 900),
            reply(""),
            used(use_tool("ls", "c2", path="./."), 950),
            reply("fine"),
        ]
    )
    events = await collect(build(tmp_path, provider), turn("go"))
    assert compacted(events) == []
    assert len(provider.requests) == 4


async def test_context_overflow_triggers_one_compaction_and_a_retry(tmp_path: Path) -> None:
    provider = ScriptedProvider(
        [ContextOverflow("too long"), reply("<summary>s</summary>"), reply("ok")]
    )
    events = await collect(build(tmp_path, provider), turn("go"))

    assert len(compacted(events)) == 1
    assert last(events).reason is RunEndReason.STOP
    assert any(isinstance(e, MessageEnd) and e.text == "ok" for e in events)


async def test_overflow_after_compaction_ends_the_run(tmp_path: Path) -> None:
    provider = ScriptedProvider(
        [ContextOverflow("too long"), reply("<summary>s</summary>"), ContextOverflow("still")]
    )
    events = await collect(build(tmp_path, provider), turn("go"))
    end = last(events)
    assert end.reason is RunEndReason.ERROR
    assert end.error == "still"


async def test_overflow_without_a_summary_ends_the_run(tmp_path: Path) -> None:
    provider = ScriptedProvider([ContextOverflow("too long"), reply(""), reply("")])
    end = last(await collect(build(tmp_path, provider), turn("go")))
    assert end.reason is RunEndReason.ERROR
    assert end.error is not None
    assert end.error.startswith("context is full")


async def test_requested_compaction_applies_to_the_next_run(tmp_path: Path) -> None:
    provider = FakeProvider([reply("a"), reply("<summary>S</summary>"), reply("b")])
    loop = build(tmp_path, provider)
    await collect(loop, turn("one"))
    loop.request_compaction()
    events = await collect(loop, turn("two"))

    assert [e.summary for e in compacted(events)] == ["S"]
    assert provider.requests[2].messages[0].content == summary_message("S")
    assert "two" in provider.requests[2].messages[1].content


async def test_a_second_request_while_it_summarizes_is_the_same_one(tmp_path: Path) -> None:
    provider = FakeProvider([reply("a"), reply("<summary>S</summary>"), reply("b")])
    loop = make_loop(tmp_path, provider, StubGate(), LoopLimits(context_window=100_000))
    await collect(loop, turn("one"))

    class Pressed(NoHooks):
        async def summary(self, history: Sequence[Message], previous: str | None) -> str | None:
            loop.request_compaction()
            return None

    loop._hooks = Pressed()  # pyright: ignore[reportPrivateUsage]
    loop.request_compaction()
    assert len(compacted(await collect(loop, turn("two")))) == 1
    provider.enqueue(reply("<summary>T</summary>"), reply("c"))
    assert compacted(await collect(loop, turn("three"))) == []


async def test_nothing_to_summarize_on_a_fresh_conversation(tmp_path: Path) -> None:
    provider = FakeProvider([reply("a")])
    loop = build(tmp_path, provider)
    loop.request_compaction()
    events = await collect(loop, turn("one"))
    assert compacted(events) == []
    assert len(provider.requests) == 1


async def test_restored_summary_seeds_the_conversation(tmp_path: Path) -> None:
    provider = FakeProvider([reply("ok")])
    loop = build(tmp_path, provider)
    loop.restore([SummaryTurn(text="earlier work")])
    await collect(loop, turn("continue"))
    messages = provider.requests[0].messages
    assert messages[0].content == summary_message("earlier work")
    assert "continue" in messages[1].content


async def test_abort_while_summarizing_ends_the_run(tmp_path: Path) -> None:
    provider = ScriptedProvider([used(use_tool("ls", "c1", path="."), 900), STALL])
    loop = build(tmp_path, provider)
    cancel = asyncio.Event()

    async def drain() -> list[AgentEvent]:
        return [event async for event in loop.run(turn("go"), cancel=cancel)]

    task = asyncio.create_task(drain())
    await asyncio.sleep(0.2)
    cancel.set()
    events = await asyncio.wait_for(task, 2)
    assert last(events).reason is RunEndReason.ABORTED
    assert compacted(events) == []


@pytest.mark.parametrize("asked", ["by hand", "by an overflow"])
async def test_stop_during_a_summary_is_a_stop_and_not_a_failure(
    tmp_path: Path, asked: str
) -> None:
    overflow = ContextOverflow("prompt is too long")
    provider = ScriptedProvider([STALL] if asked == "by hand" else [overflow, STALL])
    loop = make_loop(tmp_path, provider, StubGate())
    loop.restore([turn("before"), AssistantTurn(text="ok")])
    cancel = asyncio.Event()
    events: list[AgentEvent] = []
    run = loop.compact(cancel=cancel) if asked == "by hand" else loop.run(turn("go"), cancel=cancel)
    async for event in run:
        if isinstance(event, Compacting):
            asyncio.get_running_loop().call_later(0.05, cancel.set)
        events.append(event)
    assert (last(events).reason, last(events).error) == (RunEndReason.ABORTED, None)


async def test_compaction_that_cannot_shrink_the_prompt_is_not_repeated(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            used(use_tool("ls", "c1", path="."), 900),
            reply("<summary>notes</summary>"),
            used(use_tool("ls", "c2", path="./."), 900),
            used(use_tool("ls", "c3", path="././."), 900),
            reply("done"),
        ]
    )
    events = await collect(build(tmp_path, provider), turn("go"))

    assert len(compacted(events)) == 1
    assert last(events).reason is RunEndReason.STOP
    asked = [r for r in provider.requests if r.messages[-1].content == IN_PLACE_PROMPT]
    assert len(asked) == 1


async def test_tool_output_after_the_last_report_counts_toward_the_threshold(
    tmp_path: Path,
) -> None:
    (tmp_path / "big.txt").write_text("word " * 800)
    provider = FakeProvider(
        [
            used(use_tool("read", "c1", path="big.txt"), 300),
            reply("<summary>read the big file</summary>"),
            reply("done"),
        ]
    )
    events = await collect(build(tmp_path, provider), turn("go"))
    # The provider counted 300, but the file read after it pushes the prompt past 500.
    [event] = compacted(events)
    assert event.tokens_before > 500


class WindowedProvider(FakeProvider):
    """A provider that says how big its model's window is, as the real ones do."""

    def __init__(self, window: int, script: list[tuple[LlmEvent, ...]]) -> None:
        super().__init__(script)
        self.window = window

    async def context_window(self) -> int | None:
        return self.window


async def test_the_window_comes_from_the_provider(tmp_path: Path) -> None:
    provider = WindowedProvider(
        1000,
        [
            used(use_tool("ls", "c1", path="."), 900),
            reply("<summary>listed</summary>"),
            reply("done"),
        ],
    )
    loop = make_loop(tmp_path, provider, StubGate(), LoopLimits(compact_reserve=200))
    events = await collect(loop, turn("go"))
    assert len(compacted(events)) == 1
    fill = loop.fill()
    assert (fill.window, fill.compact_at) == (1000, 0.8)


async def test_a_run_does_not_wait_for_the_window(tmp_path: Path) -> None:
    class Slow(WindowedProvider):
        asked = 0
        answer = asyncio.Event()

        async def context_window(self) -> int | None:
            self.asked += 1
            await self.answer.wait()
            return self.window

    provider = Slow(1000, [use_tool("ls", "c1", path="."), reply("done"), reply("again")])
    loop = make_loop(tmp_path, provider, StubGate(), LoopLimits(compact_reserve=200))
    await asyncio.wait_for(collect(loop, turn("go")), timeout=2)
    assert (provider.asked, loop.fill().window_known) == (1, False)
    # The answer to that one question is taken when it is there.
    provider.answer.set()
    await asyncio.sleep(0)
    await collect(loop, turn("go on"))
    assert (loop.fill().window, loop.fill().window_known) == (1000, True)
    await loop.close()


async def test_a_provider_without_a_window_gets_the_fallback(tmp_path: Path) -> None:
    provider = FakeProvider([used(use_tool("ls", "c1", path="."), 900), reply("done")])
    loop = make_loop(tmp_path, provider, StubGate(), LoopLimits())
    events = await collect(loop, turn("go"))
    assert compacted(events) == []
    fill = loop.fill()
    assert (fill.window, fill.window_known) == (FALLBACK_WINDOW, False)


async def test_nothing_is_summarized_before_the_window_is_known(tmp_path: Path) -> None:
    # A resumed session may be long; until the first call says how big the window is, the
    # conversation is left alone unless the provider says it overflows.
    provider = WindowedProvider(1_000_000, [reply("still here")])
    loop = make_loop(tmp_path, provider, StubGate(), LoopLimits())
    loop.restore([turn("x" * 600_000), AssistantTurn(text="ok")])
    events = await collect(loop, turn("go"))
    assert compacted(events) == []
    assert loop.fill().window == 1_000_000


async def test_a_conversation_the_model_cannot_hold_is_summarized_before_it_is_sent(
    tmp_path: Path,
) -> None:
    # As after a switch to a model with a smaller window: it says so before the first call.
    provider = WindowedProvider(200_000, [reply("<summary>long</summary>"), reply("here")])
    loop = make_loop(tmp_path, provider, StubGate(), LoopLimits())
    loop.restore([turn("x" * 1_000_000), AssistantTurn(text="ok")])
    events = await collect(loop, turn("go"))
    assert [event.summary for event in compacted(events)] == ["long"]
    assert last(events).reason is RunEndReason.STOP


async def test_before_the_first_answer_the_whole_prompt_is_estimated(tmp_path: Path) -> None:
    loop = make_loop(tmp_path, FakeProvider([]), StubGate(), LoopLimits())
    empty = loop.fill()
    assert empty.tokens == pytest.approx(sum(part.tokens for part in empty.parts), abs=5)
    assert empty.tokens > 100  # the system prompt and the tools
    loop.restore([turn("y" * 4000)])
    assert loop.fill().tokens >= empty.tokens + 1000


def test_russian_is_estimated_at_twice_the_tokens_of_as_much_english() -> None:
    assert estimate_tokens(AssistantTurn(text="a" * 400)) == 100
    assert estimate_tokens(AssistantTurn(text="я" * 400)) == 200


async def test_the_newest_turns_are_kept_and_their_thinking_is_dropped(tmp_path: Path) -> None:
    native = NativeContent(provider="anthropic", blocks=({"type": "thinking", "signature": "s"},))
    ls = ToolCallRequest(id="c1", name="ls", args={"path": "."})
    loop = make_loop(
        tmp_path,
        FakeProvider([reply("<summary>talked about a</summary>"), reply("done")]),
        StubGate(),
        LoopLimits(context_window=1000, compact_reserve=500, keep_recent=120),
    )
    loop.restore(
        [
            turn("first question"),
            AssistantTurn(text="a" * 2400),
            turn("second question"),
            AssistantTurn(tool_calls=(ls,), native=native),
            ToolResultTurn(call_id="c1", name="ls", content="x" * 200),
        ]
    )
    events = await collect(loop, turn("third question"))

    [event] = compacted(events)
    assert event.kept_from == "prompt:pm_second question"
    summary, second, call, result, third, _ = loop.conversation
    assert isinstance(summary, SummaryTurn)
    assert isinstance(second, UserTurn)
    assert second.text == "second question"
    assert isinstance(call, AssistantTurn)
    assert call.tool_calls == (ls,)
    assert call.native is None
    assert isinstance(result, ToolResultTurn)
    assert isinstance(third, UserTurn)
    assert third.text == "third question"


async def test_a_run_cut_in_the_middle_keeps_its_prompt_and_latest_round(tmp_path: Path) -> None:
    (tmp_path / "big.txt").write_text("word " * 240)
    provider = FakeProvider(
        [
            used(use_tool("read", "c1", path="big.txt"), 100),
            used(use_tool("ls", "c2", path="."), 600),
            reply("<summary>read big.txt</summary>"),
            reply("done"),
        ]
    )
    limits = LoopLimits(context_window=1000, compact_reserve=500, keep_recent=100)
    loop = make_loop(tmp_path, provider, StubGate(), limits)
    events = await collect(loop, turn("go"))

    [event] = compacted(events)
    assert event.kept_from == "call:c2"
    resumed = provider.requests[-1]
    assert [message.role for message in resumed.messages] == ["user", "user", "assistant", "tool"]
    assert resumed.messages[0].content == summary_message(
        "read big.txt\n\n<read-files>\nbig.txt\n</read-files>"
    )
    assert resumed.messages[1].content.endswith("go")
    assert resumed.messages[2].tool_calls[0].id == "c2"


async def test_a_second_compaction_updates_the_first_summary(tmp_path: Path) -> None:
    provider = FakeProvider([reply("<summary>newer</summary>"), reply("done")])
    loop = build(tmp_path, provider)
    earlier = "older work\n\n<modified-files>\nold.py\n</modified-files>"
    loop.restore([SummaryTurn(text=earlier), turn("x" * 2400), AssistantTurn(text="ok")])
    events = await collect(loop, turn("go on"))

    [event] = compacted(events)
    asked = provider.requests[0].messages
    # The earlier summary opens the conversation the model is asked about.
    assert asked[0].content == summary_message(earlier)
    assert asked[-1].content == IN_PLACE_PROMPT
    assert event.summary == "newer\n\n<modified-files>\nold.py\n</modified-files>"


async def test_a_reply_to_the_room_is_never_taken_for_the_summary(tmp_path: Path) -> None:
    # Seen in a host's log: asked for a checkpoint, the model answered the room instead, and that
    # answer replaced every earlier summary.
    chat = "You opened the old copy. The new speech is in Downloads/speech.pdf."
    provider = FakeProvider([reply(chat), reply("<summary>newer</summary>"), reply("done")])
    loop = build(tmp_path, provider)
    earlier = "older work"
    loop.restore([SummaryTurn(text=earlier), turn("x" * 2400), AssistantTurn(text="ok")])
    events = await collect(loop, turn("go on"))

    [event] = compacted(events)
    [asked] = provider.requests[1].messages
    assert "<previous_summary>\nolder work\n</previous_summary>" in asked.content
    assert event.summary == "newer"


async def test_a_second_compaction_written_apart_updates_the_first_summary(
    tmp_path: Path,
) -> None:
    provider = FakeProvider([reply(""), reply("<summary>newer</summary>"), reply("done")])
    loop = build(tmp_path, provider)
    earlier = "older work\n\n<modified-files>\nold.py\n</modified-files>"
    loop.restore([SummaryTurn(text=earlier), turn("x" * 2400), AssistantTurn(text="ok")])
    events = await collect(loop, turn("go on"))

    [event] = compacted(events)
    [asked] = provider.requests[1].messages
    assert provider.requests[1].system == SUMMARY_SYSTEM
    assert "<previous_summary>\nolder work\n</previous_summary>" in asked.content
    assert asked.content.endswith(SUMMARY_PROMPT)
    assert event.summary == "newer\n\n<modified-files>\nold.py\n</modified-files>"


async def test_a_large_window_is_summarized_at_the_set_size(tmp_path: Path) -> None:
    script = [used(use_tool("ls", "c1", path="."), 170_000), reply("<summary>s</summary>")]
    provider = WindowedProvider(1_000_000, [*script, reply("done")])
    loop = make_loop(tmp_path, provider, StubGate(), LoopLimits(compact_at=160_000))
    events = await collect(loop, turn("go"))
    assert [e.summary for e in compacted(events)] == ["s"]

    below = WindowedProvider(
        1_000_000, [used(use_tool("ls", "c1", path="."), 150_000), reply("ok")]
    )
    loop = make_loop(tmp_path, below, StubGate(), LoopLimits(compact_at=160_000))
    assert compacted(await collect(loop, turn("go"))) == []


async def test_a_small_window_is_still_summarized_at_its_own_limit(tmp_path: Path) -> None:
    provider = WindowedProvider(
        1000,
        [used(use_tool("ls", "c1", path="."), 900), reply("<summary>s</summary>"), reply("ok")],
    )
    loop = make_loop(tmp_path, provider, StubGate(), LoopLimits(compact_reserve=200))
    assert len(compacted(await collect(loop, turn("go")))) == 1
    assert loop.fill().compact_at == 0.8


async def test_a_summary_cut_off_at_the_output_limit_is_not_used(tmp_path: Path) -> None:
    main = FakeProvider(
        [
            used(use_tool("ls", "c1", path="."), 900),
            reply("<summary>whole summary</summary>"),
            reply("finished"),
        ]
    )
    fast = FakeProvider([(TextDelta(text="<summary>half"), Stop(reason="max_tokens"))])
    loop = make_loop(tmp_path, main, StubGate(), LIMITS, helper=fast)
    events = await collect(loop, turn("go"))
    assert [event.summary for event in compacted(events)] == ["whole summary"]


class Summarizer(NoHooks):
    def __init__(self) -> None:
        self.seen: list[tuple[int, str | None]] = []

    async def summary(self, history: Sequence[Message], previous: str | None) -> str | None:
        self.seen.append((len(history), previous))
        return "the hook's own summary"


async def test_a_hook_writes_the_summary_in_place_of_the_model(tmp_path: Path) -> None:
    provider = FakeProvider([used(use_tool("ls", "c1", path="."), 900), reply("finished")])
    hooks = Summarizer()
    loop = make_loop(tmp_path, provider, StubGate(), LIMITS, hooks=hooks)
    events = await collect(loop, turn("go"))

    [event] = compacted(events)
    assert event.summary.startswith("the hook's own summary")
    assert hooks.seen == [(3, None)]
    # No model call went to the summary: the run went straight on.
    assert len(provider.requests) == 2
    assert last(events).reason is RunEndReason.STOP
