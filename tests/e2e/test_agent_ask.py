"""`agent.ask`: a question to the agent outside the conversation, for the host alone."""

import asyncio
from pathlib import Path

import pytest

from plural.client.connection import CommandRejected
from plural.protocol.commands import AgentAsk, PromptSubmit
from plural.protocol.envelope import ErrorCode
from plural.protocol.events import AgentAnswered, RunEnded
from tests.doubles import FakeProvider, reply
from tests.e2e.support import running_session


async def test_the_host_asks_aside_and_nothing_of_it_stays(tmp_path: Path) -> None:
    provider = FakeProvider([reply("done"), reply("Three chapters."), reply("sure")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(PromptSubmit(text="add refunds"))
        await owner.next(RunEnded)
        transcript = len(owner.client.projection.state.transcript)

        await owner.client.send(AgentAsk(request_id="r1", question="tell the change"))
        answered = await owner.next(AgentAnswered)

        assert (answered.request_id, answered.text) == ("r1", "Three chapters.")
        assert answered.problem is None
        asked = str(provider.requests[-1].messages)
        assert "add refunds" in asked
        assert "tell the change" in asked

        await owner.client.send(PromptSubmit(text="and now?"))
        await owner.next(RunEnded)
        assert "tell the change" not in str(provider.requests[-1].messages)
        assert len(owner.client.projection.state.transcript) > transcript
        await asyncio.sleep(0.1)
        assert not any(isinstance(event, AgentAnswered) for event in guest.events)


async def test_a_guest_may_not_ask_aside(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=FakeProvider()) as session:
        await session.owner()
        guest = await session.guest("Alia")
        with pytest.raises(CommandRejected) as rejected:
            await guest.client.send(AgentAsk(request_id="r1", question="what did they say?"))
        assert rejected.value.error.code is ErrorCode.FORBIDDEN


async def test_a_question_the_model_leaves_open_says_so_and_the_next_one_goes(
    tmp_path: Path,
) -> None:
    provider = FakeProvider([reply(""), reply("yes")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(AgentAsk(request_id="r1", question="well?"))
        first = await owner.next(AgentAnswered)
        assert (first.text, first.problem) == ("", "the model gave no answer")
        await owner.client.send(AgentAsk(request_id="r2", question="well?"))
        assert (await owner.next(AgentAnswered)).text == "yes"
