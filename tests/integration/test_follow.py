"""A session continued from another agent takes in what the person goes on to do there."""

import asyncio
import json
import os
import time
from datetime import UTC, datetime
from pathlib import Path

import pytest
from tests.doubles import FakeProvider, reply
from tests.integration.test_host_flow import MemoryConnection, eventually

from plural.host import follow
from plural.host.bootstrap import Host, build_host
from plural.host.config import HostSettings
from plural.host.follow import Follower
from plural.host.inbox import ForeignNews, Incoming
from plural.protocol.commands import ClientInfo, PromptSubmit, SessionHello
from plural.protocol.events import PromptAccepted, RunEnded, RunStarted, SessionWelcome
from plural.security.secrets import Redactor
from plural.storage import imports

NOW = datetime(2026, 12, 8, 12, tzinfo=UTC)


def user(minute: int, text: str, folder: Path) -> dict[str, object]:
    at = f"2026-12-08T10:{minute:02}:00Z"
    return {"type": "user", "timestamp": at, "cwd": str(folder), "message": {"content": text}}


def claude(minute: int, text: str, stop: str | None = "end_turn") -> dict[str, object]:
    message = {"content": [{"type": "text", "text": text}], "stop_reason": stop}
    at = f"2026-12-08T10:{minute:02}:00Z"
    return {"type": "assistant", "timestamp": at, "message": message}


def write(path: Path, *items: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as file:
        file.writelines(json.dumps(item) + "\n" for item in items)
    # Each write is a change of its own, however coarse the disk's clock.
    write.clock += 1_000_000  # type: ignore[attr-defined]
    os.utime(path, ns=(write.clock, write.clock))  # type: ignore[attr-defined]


@pytest.fixture
def folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(follow, "POLL_S", 0.02)
    monkeypatch.setattr(imports, "_THROWAWAY", ("/throwaway/",))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(write, "clock", time.time_ns(), raising=False)
    (tmp_path / "app").mkdir()
    return tmp_path / "app"


async def continued(home: Path, folder: Path, provider: FakeProvider) -> Host:
    [item] = imports.find(home)
    await imports.write_session(
        home / "state", item, "r_test", host_name="Dev", now=NOW, redactor=Redactor()
    )
    settings = HostSettings(
        data_dir=home / "state", workspace=folder, room="r_test", provider="fake", mcp_url=None
    )
    return await build_host(settings, provider=provider)


def prompts(connection: MemoryConnection) -> list[str]:
    return [event.text for event in connection.events() if isinstance(event, PromptAccepted)]


async def test_what_is_said_there_comes_here_and_the_agent_knows_it(folder: Path) -> None:
    home = folder.parent
    source = home / ".claude/projects/-app/abc.jsonl"
    write(source, user(1, "fix the login", folder), claude(2, "Fixed."))
    provider = FakeProvider([reply("Yes, both.")])
    host = await continued(home, folder, provider)
    actor = asyncio.create_task(host.actor.run())
    connection = MemoryConnection("c1")
    hello = SessionHello(token=host.host_token, client=ClientInfo(kind="test", version="0"))
    host.inbox.put(Incoming(connection, connection.command(hello)))
    await eventually(lambda: connection.first(SessionWelcome))
    welcome = connection.first(SessionWelcome)
    assert welcome is not None
    connection.token = welcome.token
    try:
        # A turn under way waits for its end.
        write(source, user(3, "now the logout", folder), claude(4, "Working.", "tool_use"))
        await asyncio.sleep(0.2)
        assert "now the logout" not in prompts(connection)
        write(source, claude(5, "Logout fixed."))
        await eventually(lambda: "now the logout" in prompts(connection))
        await eventually(lambda: connection.first(RunEnded))
        # Taken once, and what was there before is not taken again.
        await asyncio.sleep(0.2)
        assert prompts(connection).count("now the logout") == 1
        assert "fix the login" not in prompts(connection)

        ask = PromptSubmit(text="did you fix both?")
        host.inbox.put(Incoming(connection, connection.command(ask)))
        await eventually(lambda: provider.requests)
        said = [message.content for message in provider.requests[0].messages]
        order = [next(i for i, t in enumerate(said) if w in t) for w in ("login", "logout", "both")]
        assert order == sorted(order)
        assert any("Logout fixed." in text for text in said)

        # Claude Code goes on without a new prompt: the rest of its turn has none here either.
        await eventually(lambda: sum(isinstance(e, RunEnded) for e in connection.events()) == 2)
        write(source, claude(6, "One more thing."))
        await eventually(
            lambda: any(isinstance(e, RunStarted) and not e.prompt_id for e in connection.events())
        )
    finally:
        actor.cancel()
        await asyncio.gather(actor, return_exceptions=True)
        await host.store.close()


async def test_a_room_others_see_is_not_followed(folder: Path) -> None:
    home = folder.parent
    source = home / ".claude/projects/-app/abc.jsonl"
    write(source, user(1, "fix the login", folder), claude(2, "Fixed."))
    host = await continued(home, folder, FakeProvider([]))
    host.actor._private = lambda: False  # pyright: ignore[reportPrivateUsage]
    before = await host.store.last_seq()
    actor = asyncio.create_task(host.actor.run())
    try:
        write(source, user(3, "a private matter", folder), claude(4, "Sure."))
        await asyncio.sleep(0.2)
        assert await host.store.last_seq() == before
    finally:
        actor.cancel()
        await asyncio.gather(actor, return_exceptions=True)
        await host.store.close()


@pytest.mark.parametrize("told", ["prompt", "reply"])
async def test_news_that_cannot_be_kept_is_left_out_whole_and_once(
    folder: Path, monkeypatch: pytest.MonkeyPatch, told: str
) -> None:
    home = folder.parent
    source = home / ".claude/projects/-app/abc.jsonl"
    write(source, user(1, "fix the login", folder), claude(2, "Fixed."))
    host = await continued(home, folder, FakeProvider([reply("Here.")]))
    before = await host.store.last_seq()
    looked: list[int] = []
    look = Follower.look

    def counted(self: Follower) -> ForeignNews | None:
        found = look(self)
        if found is not None:
            looked.append(1)
            # Whatever a later format may hold that this version cannot write down.
            last = found.news.exchanges[-1]
            steps = (imports.Turn("assistant", "\ud83d"),) if told == "reply" else last.steps
            prompt = "\ud83d" if told == "prompt" else last.prompt
            found.news.exchanges[-1] = imports.Exchange(prompt, steps)
        return found

    monkeypatch.setattr(Follower, "look", counted)
    actor = asyncio.create_task(host.actor.run())
    try:
        write(source, user(3, "a good one", folder), claude(4, "Yes."))
        write(source, user(5, "a bad one", folder), claude(6, "No."))
        await eventually(lambda: looked)
        await asyncio.sleep(0.3)
        assert len(looked) == 1
        assert await host.store.last_seq() == before
        assert host.actor.state.run is None
    finally:
        actor.cancel()
        await asyncio.gather(actor, return_exceptions=True)
        await host.store.close()
