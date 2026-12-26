"""The agent's list of steps in a real session (ADR 0049)."""

from pathlib import Path

from pydantic import JsonValue

from plural.host.open_work import still_open
from plural.protocol.commands import PromptSubmit
from plural.protocol.events import RunEnded, StepsChanged
from plural.protocol.models import StepState
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import running_session


async def test_the_room_sees_the_steps_and_a_done_list_goes_with_the_next_prompt(
    tmp_path: Path,
) -> None:
    first: list[JsonValue] = [{"text": "Read the code", "state": "doing"}, {"text": "Fix it"}]
    done: list[JsonValue] = [
        {"text": "Read the code", "state": "done"},
        {"text": "Fix it", "state": "done"},
    ]
    provider = FakeProvider(
        [
            use_tool("steps", "c1", steps=first),
            use_tool("steps", "c2", steps=done),
            reply("Fixed."),
            reply("Hello."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(PromptSubmit(text="fix it"))
        # Nobody is asked about a list, and a guest sees it too.
        shown = (await guest.next(StepsChanged)).steps
        assert [step.state for step in shown] == [StepState.DOING, StepState.TODO]
        open_now = still_open(owner.client.projection.state.model_copy(update={"steps": shown}))
        assert open_now == "Your steps:\n- [>] Read the code\n- [ ] Fix it"
        assert "2 left, next: Read the code" in str(provider.requests[1].messages[-1].content)
        await owner.next(RunEnded)
        assert still_open(owner.client.projection.state) == ""

        await owner.client.send(PromptSubmit(text="hi"))
        await owner.next(RunEnded)
        assert owner.client.projection.state.steps == ()


async def test_steps_left_behind_are_ticked_off_before_the_run_ends(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            use_tool("steps", "c1", steps=[{"text": "Compare", "state": "doing"}]),
            reply("The verdict."),
            use_tool("steps", "c2", steps=[{"text": "Compare", "state": "done"}]),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="compare them"))
        await owner.next(RunEnded)
        steps = owner.client.projection.state.steps
        assert [step.state for step in steps] == [StepState.DONE]
