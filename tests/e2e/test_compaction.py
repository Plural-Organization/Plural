import asyncio
from pathlib import Path

import pytest

from plural.agent.context.compaction import IN_PLACE_PROMPT
from plural.agent.loop.messages import summary_message
from plural.agent.providers.base import LlmEvent, LlmRequest, UsageReport
from plural.client.connection import CommandRejected
from plural.host import actor
from plural.host.config import HostSettings
from plural.protocol.commands import ContextCompact, PromptSubmit
from plural.protocol.events import ContextCompacted, ContextCompacting, ContextUsage, RunEnded
from plural.protocol.models import EntryKind, Usage
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import running_session

SMALL_WINDOW = {"context_window": 1000, "compact_reserve": 500}


async def test_automatic_compaction_is_shared_and_survives_a_restart(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            (UsageReport(usage=Usage(input_tokens=900)), *use_tool("ls", "c1", path=".")),
            reply("<summary>listed the workspace</summary>"),
            reply("all done"),
        ]
    )
    async with running_session(
        tmp_path, relayed=False, provider=provider, overrides=SMALL_WINDOW
    ) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(PromptSubmit(text="look around"))
        compacted = await guest.next(ContextCompacted)
        await owner.next(RunEnded)

        assert compacted.summary == "listed the workspace"
        # The reported 900, plus an estimate of the tool round that came after it.
        assert 900 < compacted.tokens_before < 950
        state = guest.client.projection.state
        assert state.summary == "listed the workspace"
        assert any(entry.kind is EntryKind.COMPACTION for entry in state.transcript)

    resumed = FakeProvider([reply("welcome back")])
    async with running_session(
        tmp_path, relayed=False, provider=resumed, overrides=SMALL_WINDOW
    ) as session:
        owner = await session.owner()
        assert owner.client.projection.state.summary == "listed the workspace"
        await owner.client.send(PromptSubmit(text="continue"))
        await owner.next(RunEnded)
        first = resumed.requests[0].messages
        assert first[0].content == summary_message("listed the workspace")
        assert "look around" in first[1].content
        assert (first[2].role, first[2].content) == ("assistant", "all done")
        assert "continue" in first[3].content


async def test_host_can_request_compaction_and_guests_cannot(tmp_path: Path) -> None:
    provider = FakeProvider([reply("first"), reply("<summary>S</summary>"), reply("second")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(PromptSubmit(text="one"))
        await owner.next(RunEnded)

        with pytest.raises(CommandRejected):
            await guest.client.send(ContextCompact())

        await owner.client.send(ContextCompact())
        await owner.client.send(PromptSubmit(text="two"))
        compacted = await owner.next(ContextCompacted)
        assert compacted.summary == "S"
        assert provider.requests[1].messages[-1].content == IN_PLACE_PROMPT


# Room for the system prompt and the tools, which count too.
ROOMY = {"context_window": 30_000, "compact_reserve": 10_000}


async def test_an_idle_compaction_runs_now_and_everyone_watches_it(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            (UsageReport(usage=Usage(input_tokens=12_000)), *reply("first")),
            reply("<summary>talked about the repo</summary>"),
        ]
    )
    async with running_session(
        tmp_path, relayed=False, provider=provider, overrides=ROOMY
    ) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(PromptSubmit(text="one"))
        usage = await guest.next(ContextUsage)
        assert (usage.context.tokens, usage.context.window) == (12_000, 30_000)
        await guest.next(RunEnded)

        await owner.client.send(ContextCompact())
        compacting = await guest.next(ContextCompacting)
        assert 12_000 <= compacting.tokens_before <= 12_005
        assert (await guest.next(ContextCompacted)).summary == "talked about the repo"
        after = await guest.next(ContextUsage)
        assert after.context.tokens < 12_000
        ended = await guest.next(RunEnded)
        assert ended.error is None
        assert guest.client.projection.state.context == after.context


async def test_there_is_nothing_to_compact_in_a_new_session(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=FakeProvider()) as session:
        owner = await session.owner()
        with pytest.raises(CommandRejected) as rejected:
            await owner.client.send(ContextCompact())
        assert "nothing to compact" in rejected.value.error.message


class CachingProvider(FakeProvider):
    """A provider whose prompt cache lasts a set time, as Claude Code's says it does."""

    def __init__(self, ttl: float, script: list[tuple[LlmEvent, ...]]) -> None:
        super().__init__(script)
        self.cache_ttl_s = ttl


BIG_WINDOW = {"context_window": 1_000_000}


def big(*events: LlmEvent) -> tuple[LlmEvent, ...]:
    return (UsageReport(usage=Usage(input_tokens=250_000)), *events)


@pytest.fixture
def short_cache_counts(monkeypatch: pytest.MonkeyPatch) -> None:
    # The hour Claude Code's cache lasts, shrunk so the test does not wait for it.
    monkeypatch.setattr(actor, "IDLE_MIN_TTL_S", 0.0)


@pytest.mark.usefixtures("short_cache_counts")
async def test_a_quiet_room_is_summarized_before_its_cache_lapses(tmp_path: Path) -> None:
    provider = CachingProvider(0.2, [big(*reply("first")), reply("<summary>the repo</summary>")])
    async with running_session(
        tmp_path, relayed=False, provider=provider, overrides=BIG_WINDOW
    ) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(PromptSubmit(text="one"))
        await guest.next(RunEnded)

        # Nobody writes: shortly before the cache lapses, the room sees it summarized.
        compacting = await guest.next(ContextCompacting, timeout=5)
        assert compacting.tokens_before >= 250_000
        assert (await guest.next(ContextCompacted)).summary == "the repo"
        assert (await guest.next(RunEnded)).error is None
        working, summarizing = provider.requests
        # Asked at the end of the conversation the cache holds.
        assert summarizing.messages[: len(working.messages)] == working.messages
        assert summarizing.messages[-1].content == IN_PLACE_PROMPT

        # The summary is small: nothing more is planned.
        await asyncio.sleep(0.5)
        assert len(provider.requests) == 2


@pytest.mark.usefixtures("short_cache_counts")
async def test_a_small_conversation_is_not_summarized_in_a_pause(tmp_path: Path) -> None:
    provider = CachingProvider(0.1, [(UsageReport(usage=Usage(input_tokens=90_000)), *reply("a"))])
    async with running_session(
        tmp_path, relayed=False, provider=provider, overrides=BIG_WINDOW
    ) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="one"))
        await owner.next(RunEnded)
        await asyncio.sleep(0.4)
        assert len(provider.requests) == 1


@pytest.mark.usefixtures("short_cache_counts")
async def test_a_prompt_during_an_idle_summary_runs_after_it(tmp_path: Path) -> None:
    gate = asyncio.Event()

    class SlowSummary(CachingProvider):
        async def stream(self, request: LlmRequest, *, cancel: asyncio.Event):  # type: ignore[override]
            if request.messages[-1].content == IN_PLACE_PROMPT:
                await gate.wait()
            async for event in super().stream(request, cancel=cancel):
                yield event

    provider = SlowSummary(
        0.1, [big(*reply("first")), reply("<summary>S</summary>"), reply("second")]
    )
    async with running_session(
        tmp_path, relayed=False, provider=provider, overrides=BIG_WINDOW
    ) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="one"))
        await owner.next(RunEnded)
        await owner.next(ContextCompacting, timeout=5)

        await owner.client.send(PromptSubmit(text="two"))
        gate.set()
        assert (await owner.next(ContextCompacted)).summary == "S"
        await owner.next(RunEnded)
        await owner.next(RunEnded)
        last = provider.requests[-1].messages
        assert last[0].content == summary_message("S")
        assert "two" in last[-1].content


def test_a_pause_never_summarizes_below_the_floor() -> None:
    assert HostSettings.model_validate({"idle_compact_at": 5_000}).idle_compact_at == 100_000
    assert HostSettings.model_validate({"idle_compact_at": 0}).idle_compact_at == 0
