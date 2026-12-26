"""The list of steps follows the work: the model is asked for it when it falls behind (ADR 0049)."""

import asyncio
from collections.abc import AsyncIterator, Sequence
from pathlib import Path

import pytest
from pydantic import JsonValue
from tests.doubles import FakeProvider, reply, use_tool
from tests.loop_support import StubGate, collect, make_loop, turn

from plural.agent.loop import loop as loop_module
from plural.agent.loop.events import AgentEvent, MessageEnd, RunEnd, ToolEnd
from plural.agent.loop.loop import RUN_OVER, STEPS_CLOSE, STEPS_EVERY, STEPS_STALE, AgentLoop
from plural.agent.loop.messages import AssistantTurn
from plural.agent.providers.base import LlmEvent, LlmRequest, ProviderError
from plural.agent.tools.extra.steps import StepsTool
from plural.host.open_work import steps_left
from plural.protocol.models import RunEndReason


def listed(*states: str) -> list[JsonValue]:
    return [{"text": f"Step {n}", "state": state} for n, state in enumerate(states)]


def with_steps(
    tmp_path: Path, provider: FakeProvider, gate: StubGate | None = None
) -> tuple[AgentLoop, StepsTool]:
    tool = StepsTool(lambda steps: None)
    loop = make_loop(
        tmp_path,
        provider,
        gate or StubGate(),
        extra=(tool,),
        steps_left=lambda: steps_left(tool.shown or ()),
    )
    return loop, tool


def states(tool: StepsTool) -> list[str]:
    return [step.state.value for step in tool.shown or ()]


def said(events: Sequence[AgentEvent]) -> list[str]:
    return [event.text for event in events if isinstance(event, MessageEnd) and event.text]


def asked(request: LlmRequest, note: str) -> bool:
    return any(note in str(message.content) for message in request.messages)


async def test_an_answer_with_steps_left_is_followed_by_the_list_as_it_stands(
    tmp_path: Path,
) -> None:
    last = use_tool("steps", "c2", steps=listed("done", "todo"))
    provider = FakeProvider(
        [use_tool("steps", "c1", steps=listed("doing", "todo")), reply("The verdict."), last]
    )
    loop, tool = with_steps(tmp_path, provider)

    events = await collect(loop, turn("compare them"))

    # What the model says was done is done, and the step it leaves open stays open.
    assert states(tool) == ["done", "todo"]
    assert said(events) == ["The verdict."]
    assert isinstance(events[-1], RunEnd)
    assert events[-1].reason is RunEndReason.STOP
    assert len(provider.requests) == 3
    assert asked(provider.requests[2], STEPS_CLOSE)
    assert provider.requests[2].tools == provider.requests[1].tools


async def test_a_model_that_leaves_the_list_as_it_is_changes_nothing(tmp_path: Path) -> None:
    provider = FakeProvider(
        [use_tool("steps", "c1", steps=listed("doing")), reply("Which one?"), reply("OK")]
    )
    loop, tool = with_steps(tmp_path, provider)

    events = await collect(loop, turn("go"))

    assert states(tool) == ["doing"]
    assert said(events) == ["Which one?"]
    ending = loop.conversation[-1]
    assert isinstance(ending, AssistantTurn)
    assert ending.text == "Which one?"


async def test_nothing_else_runs_after_the_answer(tmp_path: Path) -> None:
    late = (
        *use_tool("steps", "c2", steps=listed("done"))[:-1],
        *use_tool("write", "late", path="late.txt", content="x"),
    )
    provider = FakeProvider(
        [use_tool("steps", "c1", steps=listed("doing")), reply("Done with it."), late]
    )
    loop, tool = with_steps(tmp_path, provider)

    events = await collect(loop, turn("go"))

    assert states(tool) == ["done"]
    assert not (tmp_path / "late.txt").exists()
    # The model reads that it did not run; the room, which has its answer, sees no failure.
    assert not [event for event in events if isinstance(event, ToolEnd) and event.call_id == "late"]
    assert RUN_OVER in str(loop.conversation[-1])


@pytest.mark.parametrize("trouble", ["fails", "hangs"])
async def test_a_provider_in_trouble_after_the_answer_does_not_spoil_the_run(
    tmp_path: Path, trouble: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(loop_module, "STEPS_CLOSE_S", 0.05)

    class Troubled(FakeProvider):
        async def stream(
            self, request: LlmRequest, *, cancel: asyncio.Event
        ) -> AsyncIterator[LlmEvent]:
            if len(self.requests) == 2:
                self.requests.append(request)
                if trouble == "fails":
                    raise ProviderError("overloaded")
                await asyncio.Event().wait()
            async for event in super().stream(request, cancel=cancel):
                yield event

    provider = Troubled([use_tool("steps", "c1", steps=listed("doing")), reply("The answer.")])
    loop, tool = with_steps(tmp_path, provider)

    events = await collect(loop, turn("go"))

    assert states(tool) == ["doing"]
    assert isinstance(events[-1], RunEnd)
    assert (events[-1].reason, events[-1].error) == (RunEndReason.STOP, None)


async def test_a_finished_list_or_a_plain_answer_costs_no_extra_call(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("steps", "c1", steps=listed("done")), reply("Done.")])
    loop, tool = with_steps(tmp_path, provider)
    await collect(loop, turn("go"))
    assert len(provider.requests) == 2

    await tool.prepare({"steps": listed("todo")}).execute(loop._tool_ctx)  # pyright: ignore[reportPrivateUsage]
    provider.enqueue(reply("Hello."))
    await collect(loop, turn("hi"))
    assert len(provider.requests) == 3


async def test_a_list_that_stands_still_through_long_work_is_mentioned(tmp_path: Path) -> None:
    work = [use_tool("ls", f"w{n}", path="." + "/." * n) for n in range(STEPS_EVERY)]
    provider = FakeProvider(
        [
            use_tool("steps", "c1", steps=listed("doing", "todo")),
            *work,
            use_tool("steps", "c2", steps=listed("done", "done")),
            reply("All done."),
        ]
    )
    loop, _ = with_steps(tmp_path, provider)

    await collect(loop, turn("go"))

    told = [asked(request, STEPS_STALE) for request in provider.requests]
    assert told.index(True) == STEPS_EVERY + 1
    assert not any(asked(request, STEPS_CLOSE) for request in provider.requests)


def beside(text: str, *states: str) -> tuple[LlmEvent, ...]:
    """An answer with the list sent in the same turn."""
    return (*reply(text)[:-1], *use_tool("steps", "last", steps=listed(*states)))


@pytest.mark.parametrize("times", [8, 20])
async def test_an_answer_beside_the_finished_list_is_the_last_word(
    tmp_path: Path, times: int
) -> None:
    report = "The second one is the most mature of the three. " * times
    provider = FakeProvider([use_tool("ls", "c1", path="."), beside(report, "done", "done")])
    loop, tool = with_steps(tmp_path, provider)

    events = await collect(loop, turn("compare them"))

    assert states(tool) == ["done", "done"]
    assert [text.strip() for text in said(events)] == [report.strip()]
    assert len(provider.requests) == 2
    assert isinstance(events[-1], RunEnd)
    assert events[-1].reason is RunEndReason.STOP


@pytest.mark.parametrize(
    ("text", "left"),
    [("All checked, now the answer.", ("done", "done")), ("A long word. " * 60, ("done", "todo"))],
)
async def test_a_short_word_or_an_open_list_does_not_end_the_run(
    tmp_path: Path, text: str, left: tuple[str, ...]
) -> None:
    provider = FakeProvider([beside(text, *left), reply("The answer."), reply("OK")])
    loop, _ = with_steps(tmp_path, provider)

    events = await collect(loop, turn("compare them"))

    assert said(events)[-1] == "The answer."
