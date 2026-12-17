from pathlib import Path

from tests.doubles import FakeProvider, reply, use_tool
from tests.loop_support import StubGate, collect, make_loop, turn

from plural.agent.loop.events import RunEnd, ToolEnd
from plural.agent.loop.loop import REPEATED
from plural.agent.loop.messages import HARNESS_SOURCE, NotesTurn
from plural.agent.loop.repeats import CIRCLING, Repeats
from plural.agent.providers.base import Stop, ToolCallReady, ToolCallRequest
from plural.agent.tools.base import ToolResult
from plural.protocol.models import RunEndReason


def call(name: str, **args: str) -> ToolCallRequest:
    return ToolCallRequest(id="c", name=name, args=dict(args))


def test_the_same_call_with_the_same_result_is_a_circle() -> None:
    repeats = Repeats(3)
    same = ToolResult("a.txt")

    assert [repeats.saw(call("ls", path="."), same) for _ in range(4)] == [
        "fine",
        "fine",
        "warn",
        "stop",
    ]


def test_asking_again_for_a_result_that_changes_is_waiting() -> None:
    repeats = Repeats(3)

    verdicts = [
        repeats.saw(call("bash_output", id="sh_1"), ToolResult(f"{lines} lines so far"))
        for lines in range(12)
    ]

    assert set(verdicts) == {"fine"}


def test_going_back_and_forth_between_two_calls_is_a_circle() -> None:
    repeats = Repeats(3)
    read, test = call("read", path="a.py"), call("bash", command="pytest")

    verdicts = [
        repeats.saw(step, ToolResult("same as before")) for step in [read, test] * 3 + [read]
    ]

    assert verdicts == ["fine"] * 5 + ["warn", "stop"]


def test_a_round_of_three_calls_is_a_circle() -> None:
    repeats = Repeats(3)
    steps = [call("read", path="a.py"), call("grep", pattern="x"), call("ls", path=".")]

    verdicts = [repeats.saw(step, ToolResult("same")) for step in steps * 3]

    assert verdicts == ["fine"] * 8 + ["warn"]


def test_another_call_after_the_warning_starts_the_count_again() -> None:
    repeats = Repeats(3)
    for _ in range(3):
        repeats.saw(call("ls", path="."), ToolResult("a.txt"))

    assert repeats.saw(call("read", path="a.txt"), ToolResult("alpha")) == "fine"
    assert repeats.saw(call("ls", path="."), ToolResult("a.txt")) == "fine"


def test_the_same_call_failing_differently_is_not_a_circle() -> None:
    repeats = Repeats(3)

    verdicts = [
        repeats.saw(call("bash", command="make"), ToolResult(f"error {n}", is_error=True))
        for n in range(5)
    ]

    assert set(verdicts) == {"fine"}


async def test_a_run_that_circles_is_told_and_goes_on(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("ls", path=".")] * 3 + [reply("I was stuck on ls.")])
    loop = make_loop(tmp_path, provider, StubGate())

    events = await collect(loop, turn("look around"))

    last = events[-1]
    assert isinstance(last, RunEnd)
    assert last.reason is RunEndReason.STOP
    assert len([event for event in events if isinstance(event, ToolEnd)]) == 3
    notes = [m for m in loop.conversation if isinstance(m, NotesTurn) and m.text == CIRCLING]
    assert [note.source for note in notes] == [HARNESS_SOURCE]
    assert CIRCLING in str(provider.requests[3].messages[-1].content)


async def test_a_run_that_circles_on_after_it_was_told_ends(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("ls", path=".")] * 6)

    events = await collect(make_loop(tmp_path, provider, StubGate()), turn("look around"))

    last = events[-1]
    assert isinstance(last, RunEnd)
    assert last.reason is RunEndReason.LIMIT
    assert last.error == REPEATED
    assert len([event for event in events if isinstance(event, ToolEnd)]) == 4


async def test_a_run_that_leaves_the_circle_is_not_ended(tmp_path: Path) -> None:
    provider = FakeProvider(
        [use_tool("ls", path=".")] * 3
        + [use_tool("read", path="a.txt")]
        + [use_tool("ls", path=".")] * 2
        + [reply("done")]
    )

    events = await collect(make_loop(tmp_path, provider, StubGate()), turn("look around"))

    last = events[-1]
    assert isinstance(last, RunEnd)
    assert last.reason is RunEndReason.STOP


async def test_waiting_for_a_command_that_prints_nothing_is_not_a_circle(tmp_path: Path) -> None:
    provider = FakeProvider(
        [use_tool("bash", command="sleep 30", run_in_background=True)]
        + [use_tool("bash_output", id="bg_1")] * 6
        + [reply("still going")]
    )

    events = await collect(make_loop(tmp_path, provider, StubGate()), turn("run it"))

    last = events[-1]
    assert isinstance(last, RunEnd)
    assert last.reason is RunEndReason.STOP
    ended = [event.result for event in events if isinstance(event, ToolEnd)]
    assert all(result.waiting for result in ended[1:])


async def test_the_same_calls_in_one_turn_are_warned_about_before_the_run_ends(
    tmp_path: Path,
) -> None:
    many = [
        ToolCallReady(call=ToolCallRequest(id=f"c{n}", name="ls", args={"path": "."}))
        for n in range(5)
    ]
    provider = FakeProvider([(*many, Stop(reason="tool_use")), reply("I was stuck on ls.")])

    events = await collect(make_loop(tmp_path, provider, StubGate()), turn("look around"))

    last = events[-1]
    assert isinstance(last, RunEnd)
    assert last.reason is RunEndReason.STOP
    assert CIRCLING in str(provider.requests[1].messages[-1].content)
