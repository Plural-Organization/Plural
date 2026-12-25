import asyncio
from datetime import UTC, datetime
from pathlib import Path

import pytest
from tests.doubles import FakeProvider, reply
from tests.loop_support import StubGate, make_loop

from plural.agent.loop.loop import TITLE_SYSTEM
from plural.agent.loop.models import AskFailed
from plural.agent.providers.base import LLMProvider
from plural.core.provenance import direct
from plural.host.naming import NAME_CHARS, SessionNamer, tidy
from plural.protocol.events import PromptAccepted
from plural.protocol.models import Delivery, Role
from plural.storage.sessions import read_session, session_path
from plural.storage.sqlite_store import SqliteEventStore

LONG = "please look at why signing in sends people back to the first page"


class Named:
    """A session with one prompt, and a model that answers with `written`."""

    def __init__(self, store: SqliteEventStore, path: Path, written: str | Exception) -> None:
        self.path = path
        self.asked: list[str] = []
        self.told: list[str] = []

        async def ask(prompt: str) -> str:
            self.asked.append(prompt)
            if isinstance(written, Exception):
                raise written
            return written

        self.namer = SessionNamer(
            path,
            store,
            ask,
            scrub=lambda text: text.replace("sk-secret", "[redacted]"),
            on_named=self.told.append,
        )

    @property
    def title(self) -> str:
        info = read_session(self.path)
        assert info is not None
        return info.title


async def session(
    tmp_path: Path, written: str | Exception, *, prompt: str = LONG, title: str | None = None
) -> tuple[SqliteEventStore, Named]:
    path = session_path(tmp_path, "r_AAAA1")
    store = await SqliteEventStore.open(path)
    accepted = PromptAccepted(
        prompt_id="pm_1",
        author_id="p_host",
        text=prompt,
        delivery=Delivery.NOW,
        provenance=direct("p_host", Role.HOST),
    )
    await store.append(accepted, event_id="e_1", ts=datetime.now(UTC), actor_id="p_host")
    if title is not None:
        await store.set_meta("title", title)
    return store, Named(store, path, written)


async def test_a_session_is_named_once_after_its_first_prompt(tmp_path: Path) -> None:
    store, named = await session(tmp_path, "“Sign-in loop sk-secret.”")
    await named.namer.prompted()
    await named.namer.prompted()
    await store.close()
    assert named.asked == [LONG]
    assert named.title == "Sign-in loop [redacted]"
    assert named.told == ["Sign-in loop [redacted]"]


@pytest.mark.parametrize(
    ("prompt", "title"), [("fix the login bug", None), (LONG, "Chosen by a person")]
)
async def test_a_short_prompt_and_a_chosen_title_ask_nothing(
    tmp_path: Path, prompt: str, title: str | None
) -> None:
    store, named = await session(tmp_path, "Other", prompt=prompt, title=title)
    await named.namer.prompted()
    await store.close()
    assert named.asked == []
    assert named.title == (title or prompt)


@pytest.mark.parametrize("written", ["", AskFailed("busy"), RuntimeError("broken")])
async def test_without_a_name_the_first_prompt_stays(
    tmp_path: Path, written: str | Exception
) -> None:
    store, named = await session(tmp_path, written)
    await named.namer.prompted()
    await store.close()
    assert named.title == LONG
    assert named.told == []


def test_a_name_is_one_short_line() -> None:
    assert tidy(' "Очередь\n сообщений". ') == "Очередь сообщений"
    assert tidy("«Приветствие и ответ».") == "Приветствие и ответ"
    # Quotes around a word stay whole.
    assert tidy("Приветствие и ответ «да»") == "Приветствие и ответ «да»"
    assert tidy('"да" или "нет"') == '"да" или "нет"'
    assert tidy('"') == '"'
    assert len(tidy("word " * 40)) <= NAME_CHARS


class Kept(FakeProvider):
    """A provider that keeps the conversation itself, as an agent CLI does."""

    def __init__(self) -> None:
        super().__init__()
        self.beside = Closing()

    def aside(self) -> LLMProvider:
        return self.beside


class Closing(FakeProvider):
    closed = False

    async def close(self) -> None:
        self.closed = True


async def test_the_name_is_asked_beside_the_conversation(tmp_path: Path) -> None:
    kept = Kept()
    kept.beside.enqueue(reply("<title>Sign-in loop</title>"))
    loop = make_loop(tmp_path, kept, StubGate())
    assert await loop.title(LONG) == "Sign-in loop"
    await asyncio.sleep(0.01)
    assert kept.requests == []
    assert kept.beside.closed
    (request,) = kept.beside.requests
    assert request.system == TITLE_SYSTEM
    assert request.tools == ()
    assert LONG in request.messages[0].content
    assert [(spend.role, spend.who) for spend in loop.take_spending()] == [("main", "title")]
