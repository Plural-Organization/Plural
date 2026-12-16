from pathlib import Path

import pytest
from pydantic import JsonValue

from plural.client.reconnect import CommandRejected
from plural.protocol.commands import (
    ApprovalRespond,
    DelegationAccept,
    DelegationFinish,
    DelegationProgress,
    GuestAgentSet,
    HelperSet,
    PromptSubmit,
    QuestionAnswer,
    RunAbort,
)
from plural.protocol.events import (
    ApprovalRequested,
    DelegationAccepted,
    DelegationFinished,
    DelegationRequested,
    GuestAgentChanged,
    HelperChanged,
    QuestionAnswered,
    QuestionAsked,
    RunEnded,
    ToolEnded,
    ToolOutput,
)
from plural.protocol.models import (
    ApprovalDecision,
    DelegationKind,
    DelegationOutcome,
    GuestAgent,
)
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import Watcher, running_session

QUESTIONS: list[JsonValue] = [
    {
        "question": "Which database should the cache use?",
        "header": "Database",
        "options": [
            {"label": "Redis (Recommended)", "description": "Already in the stack"},
            {"label": "SQLite", "description": "No new service"},
        ],
    }
]


async def approve(owner: Watcher) -> None:
    approval = (await owner.next(ApprovalRequested)).approval
    await owner.client.send(
        ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
    )


async def test_the_agent_asks_and_goes_on_with_the_answer(tmp_path: Path) -> None:
    provider = FakeProvider(
        [use_tool("ask_user", "c1", questions=QUESTIONS), reply("Redis it is.")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        await owner.client.send(PromptSubmit(text="add a cache"))
        asked = (await guest.next(QuestionAsked)).question
        assert asked.asked_of == owner.client.projection.me_id
        assert asked.items[0].options[0].label == "Redis (Recommended)"

        await owner.client.send(QuestionAnswer(question_id=asked.id, answers=("Redis",)))
        answered = await guest.next(QuestionAnswered)
        assert (answered.answers, answered.skipped) == (("Redis",), False)
        ended = await owner.next(ToolEnded)
        assert ended.ok
        await owner.next(RunEnded)
        assert "→ Redis" in provider.requests[1].messages[-1].content


async def test_only_the_person_asked_or_the_host_answers(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("ask_user", "c1", questions=QUESTIONS), reply("ok")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        asker = await session.guest("Aigerim")
        other = await session.guest("Dauren")
        await asker.client.send(PromptSubmit(text="add a cache"))
        asked = (await asker.next(QuestionAsked)).question
        assert asked.asked_of == asker.client.projection.me_id

        with pytest.raises(CommandRejected):
            await other.client.send(QuestionAnswer(question_id=asked.id, answers=("SQLite",)))
        await owner.client.send(QuestionAnswer(question_id=asked.id, answers=("SQLite",)))
        assert (await asker.next(QuestionAnswered)).answered_by == owner.client.projection.me_id


async def test_the_agent_is_told_who_answered(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("ask_user", "c1", questions=QUESTIONS), reply("ok")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        asker = await session.guest("Aigerim")
        await asker.client.send(PromptSubmit(text="add a cache"))
        asked = (await asker.next(QuestionAsked)).question
        await asker.client.send(QuestionAnswer(question_id=asked.id, answers=("SQLite",)))
        await owner.next(RunEnded)
        # Her word, under her name: not "the person", and not the host's.
        assert "A guest, Aigerim, answered:" in provider.requests[1].messages[-1].content


async def test_the_agent_asks_a_person_it_names(tmp_path: Path) -> None:
    provider = FakeProvider(
        [use_tool("ask_user", "c1", questions=QUESTIONS, to="dauren"), reply("ok")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        asker = await session.guest("Aigerim")
        named = await session.guest("Dauren")
        await asker.client.send(PromptSubmit(text="add a cache"))
        asked = (await named.next(QuestionAsked)).question
        assert (asked.asked_of, asked.everyone) == (named.client.projection.me_id, False)
        # The one who sent the prompt was not asked, so it is not hers to answer.
        with pytest.raises(CommandRejected):
            await asker.client.send(QuestionAnswer(question_id=asked.id, answers=("Redis",)))
        await named.client.send(QuestionAnswer(question_id=asked.id, answers=("SQLite",)))
        await owner.next(RunEnded)
        assert "A guest, Dauren, answered:" in provider.requests[1].messages[-1].content


async def test_a_question_for_everyone_takes_the_first_answer(tmp_path: Path) -> None:
    provider = FakeProvider(
        [use_tool("ask_user", "c1", questions=QUESTIONS, to="everyone"), reply("ok")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        other = await session.guest("Dauren")
        await owner.client.send(PromptSubmit(text="add a cache"))
        asked = (await other.next(QuestionAsked)).question
        assert asked.everyone
        await other.client.send(QuestionAnswer(question_id=asked.id, answers=("SQLite",)))
        await owner.next(RunEnded)
        assert "A guest, Dauren, answered:" in provider.requests[1].messages[-1].content
        # It is closed: a second answer has nothing to answer.
        with pytest.raises(CommandRejected):
            await owner.client.send(QuestionAnswer(question_id=asked.id, answers=("Redis",)))


async def test_consent_asked_of_the_host_is_not_the_guests_to_give(tmp_path: Path) -> None:
    """A guest asks for something to be deleted; the agent asks the host. The guest who asked
    cannot answer for the host, and the agent is told it was the host who did."""
    provider = FakeProvider(
        [use_tool("ask_user", "c1", questions=QUESTIONS, to="host"), reply("ok")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Fil")
        await guest.client.send(PromptSubmit(text="delete the attachments folder"))
        asked = (await guest.next(QuestionAsked)).question
        assert asked.asked_of == owner.client.projection.me_id
        with pytest.raises(CommandRejected, match="asked someone else"):
            await guest.client.send(QuestionAnswer(question_id=asked.id, answers=("Redis",)))
        await owner.client.send(QuestionAnswer(question_id=asked.id, answers=("SQLite",)))
        await owner.next(RunEnded)
        answer = provider.requests[1].messages[-1].content
        assert "The host, " in answer
        assert "A guest" not in answer


async def test_a_name_nobody_in_the_room_has_tells_the_agent_who_is_here(tmp_path: Path) -> None:
    provider = FakeProvider(
        [use_tool("ask_user", "c1", questions=QUESTIONS, to="Timur"), reply("ok")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await session.guest("Aigerim")
        await owner.client.send(PromptSubmit(text="add a cache"))
        ended = await owner.next(ToolEnded)
        assert not ended.ok
        assert "Timur is not in the room" in ended.output
        assert "Aigerim" in ended.output
        await owner.next(RunEnded)
        assert not any(isinstance(event, QuestionAsked) for event in owner.events)


async def test_a_skipped_question_tells_the_agent_to_use_its_judgment(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("ask_user", "c1", questions=QUESTIONS), reply("ok")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="add a cache"))
        asked = (await owner.next(QuestionAsked)).question
        await owner.client.send(QuestionAnswer(question_id=asked.id, answers=None))
        assert (await owner.next(QuestionAnswered)).skipped
        ended = await owner.next(ToolEnded)
        assert not ended.ok
        assert "best judgment" in ended.output


async def test_stopping_the_run_closes_its_question(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("ask_user", "c1", questions=QUESTIONS), reply("ok")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="add a cache"))
        await owner.next(QuestionAsked)
        await owner.client.send(RunAbort())
        assert (await owner.next(QuestionAnswered)).skipped
        await owner.next(RunEnded)
        assert owner.client.projection.state.questions == {}


async def lend(guest: Watcher) -> None:
    await guest.client.send(HelperSet(agent="Claude Code"))
    assert (await guest.next(HelperChanged)).helper is not None


async def test_a_teammates_agent_takes_a_task_and_reports_back(tmp_path: Path) -> None:
    provider = FakeProvider([])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        await lend(guest)
        provider.enqueue(
            use_tool("teammate", "c1", person="Aigerim", task="Run the iOS tests on your Mac"),
            reply("Her tests pass."),
        )
        await owner.client.send(PromptSubmit(text="check iOS"))
        await approve(owner)

        task = (await guest.next(DelegationRequested)).delegation
        assert (task.to, task.task) == (
            guest.client.projection.me_id,
            "Run the iOS tests on your Mac",
        )
        await guest.client.send(DelegationAccept(delegation_id=task.id))
        await guest.next(DelegationAccepted)
        await guest.client.send(DelegationProgress(delegation_id=task.id, line="xcodebuild test"))
        await guest.client.send(DelegationFinish(delegation_id=task.id, report="42 tests passed."))

        finished = await owner.next(DelegationFinished)
        assert finished.outcome is DelegationOutcome.DONE
        ended = await owner.next(ToolEnded)
        assert ended.ok
        assert "42 tests passed." in ended.output
        live = [event.chunk for event in owner.events if isinstance(event, ToolOutput)]
        assert any("xcodebuild test" in chunk for chunk in live)
        await owner.next(RunEnded)


async def test_a_question_reaches_the_teammate_marked_as_a_question(tmp_path: Path) -> None:
    provider = FakeProvider([])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        await lend(guest)
        provider.enqueue(
            use_tool(
                "teammate",
                "c1",
                person="Aigerim",
                task="Which table holds refresh tokens?",
                kind="question",
            ),
            reply("It is auth_sessions."),
        )
        await owner.client.send(PromptSubmit(text="where are refresh tokens kept"))
        await approve(owner)

        asked = (await guest.next(DelegationRequested)).delegation
        assert (asked.kind, asked.task) == (
            DelegationKind.QUESTION,
            "Which table holds refresh tokens?",
        )
        await guest.client.send(DelegationFinish(delegation_id=asked.id, report="auth_sessions"))
        ended = await owner.next(ToolEnded)
        assert ended.ok
        assert "auth_sessions" in ended.output
        await owner.next(RunEnded)


async def test_a_task_is_a_task_unless_the_agent_says_question(tmp_path: Path) -> None:
    provider = FakeProvider([])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        await lend(guest)
        provider.enqueue(
            use_tool("teammate", "c1", person="Aigerim", task="Run the tests"), reply("ok")
        )
        await owner.client.send(PromptSubmit(text="check"))
        await approve(owner)
        task = (await guest.next(DelegationRequested)).delegation
        assert task.kind is DelegationKind.TASK
        await guest.client.send(DelegationFinish(delegation_id=task.id, declined=True))
        await owner.next(RunEnded)


async def test_a_declined_question_says_question(tmp_path: Path) -> None:
    provider = FakeProvider([])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        await lend(guest)
        provider.enqueue(
            use_tool("teammate", "c1", person="Aigerim", task="Why?", kind="question"),
            reply("I will look myself."),
        )
        await owner.client.send(PromptSubmit(text="ask her"))
        await approve(owner)
        asked = (await guest.next(DelegationRequested)).delegation
        await guest.client.send(DelegationFinish(delegation_id=asked.id, declined=True))
        ended = await owner.next(ToolEnded)
        assert not ended.ok
        assert "turned the question down" in ended.output
        await owner.next(RunEnded)


async def test_a_declined_task_comes_back_to_the_agent(tmp_path: Path) -> None:
    provider = FakeProvider([])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        await lend(guest)
        provider.enqueue(
            use_tool("teammate", "c1", person="Aigerim", task="Deploy"), reply("I will do it.")
        )
        await owner.client.send(PromptSubmit(text="deploy"))
        await approve(owner)
        task = (await guest.next(DelegationRequested)).delegation
        await guest.client.send(DelegationFinish(delegation_id=task.id, declined=True))
        ended = await owner.next(ToolEnded)
        assert not ended.ok
        assert "turned the task down" in ended.output


async def test_only_the_teammate_a_task_went_to_may_answer_it(tmp_path: Path) -> None:
    provider = FakeProvider([])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        other = await session.guest("Dauren")
        await lend(guest)
        provider.enqueue(use_tool("teammate", "c1", person="Aigerim", task="Deploy"), reply("ok"))
        await owner.client.send(PromptSubmit(text="deploy"))
        await approve(owner)
        task = (await guest.next(DelegationRequested)).delegation
        with pytest.raises(CommandRejected):
            await other.client.send(DelegationFinish(delegation_id=task.id, report="done"))


async def test_a_task_fails_when_the_teammate_leaves(tmp_path: Path) -> None:
    provider = FakeProvider([])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        await lend(guest)
        provider.enqueue(use_tool("teammate", "c1", person="Aigerim", task="Deploy"), reply("ok"))
        await owner.client.send(PromptSubmit(text="deploy"))
        await approve(owner)
        await guest.next(DelegationRequested)
        await guest.stop()
        finished = await owner.next(DelegationFinished)
        assert finished.outcome is DelegationOutcome.FAILED
        ended = await owner.next(ToolEnded)
        assert "left the session" in ended.output
        assert owner.client.projection.state.helpers == {}


async def test_the_host_cannot_lend_an_agent_to_itself(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=FakeProvider([])) as session:
        owner = await session.owner()
        with pytest.raises(CommandRejected):
            await owner.client.send(HelperSet(agent="Claude Code"))


async def test_with_guests_on_their_own_agents_a_guests_prompt_goes_to_theirs(
    tmp_path: Path,
) -> None:
    provider = FakeProvider([])  # the host's model must not be called
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        await lend(guest)
        await owner.client.send(GuestAgentSet(mode=GuestAgent.OWN))
        await owner.next(GuestAgentChanged)
        await guest.client.send(PromptSubmit(text="add a dark theme toggle"))
        task = (await guest.next(DelegationRequested)).delegation
        assert task.task.endswith("add a dark theme toggle")
        await guest.client.send(DelegationAccept(delegation_id=task.id))
        await guest.client.send(DelegationFinish(delegation_id=task.id, report="Added it."))
        ended = await owner.next(ToolEnded)
        assert ended.ok
        assert "Added it." in ended.output
        assert (await owner.next(RunEnded)).reason.value == "stop"
        assert provider.requests == []


async def test_the_hosts_own_prompts_stay_with_the_hosts_agent(tmp_path: Path) -> None:
    provider = FakeProvider([reply("host answer")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Aigerim")
        await lend(guest)
        await owner.client.send(GuestAgentSet(mode=GuestAgent.OWN))
        await owner.next(GuestAgentChanged)
        await owner.client.send(PromptSubmit(text="hi"))
        await owner.next(RunEnded)
        assert len(provider.requests) == 1
