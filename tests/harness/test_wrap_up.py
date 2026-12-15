import asyncio
from collections.abc import AsyncIterator
from pathlib import Path

from tests.doubles import FakeProvider, reply, use_tool
from tests.loop_support import StubGate, collect, make_loop, turn

from plural.agent.loop.events import MessageEnd, RunEnd, ToolEnd
from plural.agent.loop.loop import OUT_OF_TURNS, WRAP_UP, LoopLimits
from plural.agent.loop.messages import AssistantTurn, ToolResultTurn
from plural.agent.providers.base import LlmEvent, LlmRequest, ProviderError
from plural.protocol.models import RunEndReason

TWO_TURNS = LoopLimits(max_turns=2, repeat_limit=10)


def steps(count: int) -> list[tuple[LlmEvent, ...]]:
    return [use_tool("ls", f"c{i}", path="." + "/." * i) for i in range(count)]


async def test_a_run_out_of_turns_ends_on_an_account_of_where_it_stands(tmp_path: Path) -> None:
    provider = FakeProvider([*steps(2), reply("Listed the folder twice. The tests are not run.")])
    loop = make_loop(tmp_path, provider, StubGate(), TWO_TURNS)

    events = await collect(loop, turn("look around"))

    last = events[-1]
    assert isinstance(last, RunEnd)
    assert (last.reason, last.error) == (RunEndReason.LIMIT, "max turns reached")
    said = [event.text for event in events if isinstance(event, MessageEnd) and event.text]
    assert said == ["Listed the folder twice. The tests are not run."]
    asked = provider.requests[2]
    assert WRAP_UP in str(asked.messages[-1].content)
    # The tools are declared as before, so the provider's cached prompt still fits.
    assert asked.tools == provider.requests[1].tools
    assert isinstance(loop.conversation[-1], AssistantTurn)


async def test_a_call_made_in_the_last_answer_is_not_run(tmp_path: Path) -> None:
    provider = FakeProvider([*steps(2), use_tool("write", "late", path="late.txt", content="x")])
    loop = make_loop(tmp_path, provider, StubGate(), TWO_TURNS)

    events = await collect(loop, turn("look around"))

    assert not (tmp_path / "late.txt").exists()
    late = [event for event in events if isinstance(event, ToolEnd) and event.call_id == "late"]
    assert [(end.result.content, end.result.is_error) for end in late] == [(OUT_OF_TURNS, True)]
    answered = loop.conversation[-1]
    assert isinstance(answered, ToolResultTurn)
    assert answered.call_id == "late"
    assert isinstance(events[-1], RunEnd)
    assert events[-1].reason is RunEndReason.LIMIT


async def test_a_provider_that_fails_on_the_last_call_still_ends_on_the_limit(
    tmp_path: Path,
) -> None:
    class FailsThird(FakeProvider):
        async def stream(
            self, request: LlmRequest, *, cancel: asyncio.Event
        ) -> AsyncIterator[LlmEvent]:
            if len(self.requests) == 2:
                self.requests.append(request)
                raise ProviderError("overloaded")
            async for event in super().stream(request, cancel=cancel):
                yield event

    loop = make_loop(tmp_path, FailsThird(steps(2)), StubGate(), TWO_TURNS)

    events = await collect(loop, turn("look around"))

    last = events[-1]
    assert isinstance(last, RunEnd)
    assert (last.reason, last.error) == (RunEndReason.LIMIT, "max turns reached")


async def test_a_run_that_ends_in_its_turns_is_asked_nothing_more(tmp_path: Path) -> None:
    provider = FakeProvider([*steps(1), reply("done")])
    loop = make_loop(tmp_path, provider, StubGate(), TWO_TURNS)

    events = await collect(loop, turn("look around"))

    assert isinstance(events[-1], RunEnd)
    assert events[-1].reason is RunEndReason.STOP
    assert len(provider.requests) == 2
    assert all(WRAP_UP not in str(m.content) for m in provider.requests[-1].messages)
