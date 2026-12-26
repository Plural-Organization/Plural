import asyncio
from pathlib import Path

import pytest

from plural.agent.loop.tool_runner import PUT_OFF
from plural.client.connection import CommandRejected
from plural.protocol.commands import (
    MAX_PROMPT_CHARS,
    ApprovalRespond,
    ParticipantRevoke,
    ParticipantSetRole,
    PromptSubmit,
    QueueCancel,
    RunAbort,
)
from plural.protocol.envelope import ErrorCode
from plural.protocol.events import (
    ApprovalRequested,
    ApprovalResolved,
    PromptDequeued,
    RunEnded,
    ToolEnded,
)
from plural.protocol.models import (
    ApprovalDecision,
    Delivery,
    DequeueReason,
    EntryKind,
    Role,
    RunEndReason,
)
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import Session, Watcher, running_session


def waiting_provider() -> FakeProvider:
    return FakeProvider(
        [
            use_tool("bash", "c1", command="echo hello"),
            reply("first done"),
            reply("second done"),
            reply("third done"),
        ]
    )


async def hold_a_run(owner: Watcher) -> str:
    await owner.client.send(PromptSubmit(text="start"))
    approval = (await owner.next(ApprovalRequested)).approval
    return approval.id


async def test_prompts_sent_during_a_run_wait_in_the_queue(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=waiting_provider()) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        approval_id = await hold_a_run(owner)

        await guest.client.send(PromptSubmit(text="and then this"))
        await guest.client.send(PromptSubmit(text="and this", delivery=Delivery.FOLLOW_UP))
        queue = guest.client.projection.state.queue
        assert [(entry.text, entry.delivery) for entry in queue] == [
            ("and then this", Delivery.NOW),
            ("and this", Delivery.FOLLOW_UP),
        ]
        assert queue[0].author_id == guest.client.projection.me_id

        await owner.client.send(
            ApprovalRespond(approval_id=approval_id, decision=ApprovalDecision.ONCE)
        )
        await owner.next(RunEnded)
        assert owner.client.projection.state.queue == ()
        reasons = [e.reason for e in owner.events if isinstance(e, PromptDequeued)]
        assert reasons == [DequeueReason.DELIVERED, DequeueReason.DELIVERED]
        # Each queued prompt joins the conversation where the agent took it: the steer after the
        # tool call, the follow-up after the reply it waited for.
        said = [
            entry.text
            for entry in owner.client.projection.state.transcript
            if entry.kind in (EntryKind.PROMPT, EntryKind.ASSISTANT) and entry.text
        ]
        assert said == ["start", "and then this", "first done", "and this", "second done"]


async def test_the_author_and_the_host_can_cancel_a_queued_prompt(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=waiting_provider()) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        other = await session.guest("Bek")
        await hold_a_run(owner)
        await guest.client.send(PromptSubmit(text="mine"))
        await guest.client.send(PromptSubmit(text="also mine"))
        first, second = guest.client.projection.state.queue

        with pytest.raises(CommandRejected) as stranger:
            await other.client.send(QueueCancel(prompt_id=first.prompt_id))
        assert stranger.value.error.code is ErrorCode.FORBIDDEN

        await guest.client.send(QueueCancel(prompt_id=first.prompt_id))
        cancelled = await owner.next(PromptDequeued)
        assert (cancelled.prompt_id, cancelled.reason) == (first.prompt_id, DequeueReason.CANCELLED)

        await owner.client.send(QueueCancel(prompt_id=second.prompt_id))
        assert (await owner.next(PromptDequeued)).prompt_id == second.prompt_id
        assert owner.client.projection.state.queue == ()
        ids = {entry.id for entry in owner.client.projection.state.transcript}
        assert first.prompt_id not in ids
        assert second.prompt_id not in ids

        with pytest.raises(CommandRejected) as gone:
            await owner.client.send(QueueCancel(prompt_id=second.prompt_id))
        assert gone.value.error.code is ErrorCode.NOT_FOUND


async def test_a_prompt_that_already_reached_the_agent_cannot_be_cancelled(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=waiting_provider()) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        approval_id = await hold_a_run(owner)
        await guest.client.send(PromptSubmit(text="soon"))
        entry = guest.client.projection.state.queue[0]
        await owner.client.send(
            ApprovalRespond(approval_id=approval_id, decision=ApprovalDecision.ONCE)
        )
        await owner.next(PromptDequeued)
        with pytest.raises(CommandRejected) as late:
            await guest.client.send(QueueCancel(prompt_id=entry.prompt_id))
        assert late.value.error.code is ErrorCode.NOT_FOUND


@pytest.mark.parametrize("removed", [True, False])
async def test_what_someone_queued_is_withdrawn_with_their_right_to_ask(
    tmp_path: Path, removed: bool
) -> None:
    async with running_session(tmp_path, relayed=False, provider=waiting_provider()) as session:
        owner = await session.owner()
        guest, other = await session.guest("Alia"), await session.guest("Bek")
        await hold_a_run(owner)
        await guest.client.send(PromptSubmit(text="mine"))
        await other.client.send(PromptSubmit(text="stays"))
        person = guest.client.projection.me_id
        assert person is not None
        await owner.client.send(
            ParticipantRevoke(participant_id=person)
            if removed
            else ParticipantSetRole(participant_id=person, role=Role.VIEWER)
        )
        assert (await owner.next(PromptDequeued)).reason is DequeueReason.CANCELLED
        assert [queued.text for queued in owner.client.projection.state.queue] == ["stays"]


async def test_the_hosts_message_is_read_before_an_open_card_is_answered(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            use_tool("bash", "c1", command="echo hello"),
            (*reply("It prints hello.")[:-1], *use_tool("bash", "c2", command="echo hello")),
            reply("Done."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await hold_a_run(owner)
        await owner.client.send(PromptSubmit(text="what does it do?"))
        assert (await owner.next(ApprovalResolved)).put_off
        assert (await owner.next(ToolEnded)).output == PUT_OFF
        # The agent answers and asks again, and that card waits as usual.
        again = (await owner.next(ApprovalRequested)).approval
        assert "what does it do?" in str(provider.requests[1].messages[-1].content)
        await owner.client.send(
            ApprovalRespond(approval_id=again.id, decision=ApprovalDecision.ONCE)
        )
        assert (await owner.next(ToolEnded)).ok
        assert (await owner.next(RunEnded)).reason is RunEndReason.STOP


async def test_a_guests_message_leaves_the_hosts_card_open(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=waiting_provider()) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        approval_id = await hold_a_run(owner)
        await guest.client.send(PromptSubmit(text="and this"))
        await owner.client.send(PromptSubmit(text="later", delivery=Delivery.FOLLOW_UP))
        await asyncio.sleep(0.1)
        assert list(owner.client.projection.state.approvals) == [approval_id]


async def test_aborting_the_run_drops_what_was_queued(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=waiting_provider()) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await hold_a_run(owner)
        await guest.client.send(PromptSubmit(text="never runs"))
        await owner.client.send(RunAbort())
        await owner.next(RunEnded)
        dropped = await owner.next(PromptDequeued)
        assert dropped.reason is DequeueReason.DROPPED
        assert guest.client.projection.state.queue == ()
        # It never reached the agent, so it is not part of the conversation either.
        texts = [entry.text for entry in guest.client.projection.state.transcript]
        assert "never runs" not in texts


async def test_a_prompt_during_an_idle_session_is_never_queued(session: Session) -> None:
    guest = await session.guest("Alia")
    await guest.client.send(PromptSubmit(text="hello"))
    assert guest.client.projection.state.queue == ()


async def test_a_prompt_past_the_limit_is_refused_without_its_text(session: Session) -> None:
    owner = await session.owner()
    text = "x" * (MAX_PROMPT_CHARS + 1)
    with pytest.raises(CommandRejected) as rejected:
        # Built without checks, as a client that does not know the limit sends it.
        await owner.client.send(PromptSubmit.model_construct(text=text))
    assert rejected.value.error.code is ErrorCode.INVALID
    assert str(MAX_PROMPT_CHARS) in rejected.value.error.message
    assert len(rejected.value.error.message) < 300
