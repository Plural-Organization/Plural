"""Names a session in a few words after its first prompt, as its lists show it.

A name is asked for once per host, outside any run, and is never worth an error: without one the
session goes by its first prompt, as before. A title a person chose always wins.
"""

import asyncio
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Final, Protocol

import structlog

from plural.agent.loop.models import AskFailed
from plural.storage.sessions import NAME, read_session

log = structlog.get_logger(__name__)

# A prompt this short is its own name.
SHORT_CHARS: Final = 32
NAME_CHARS: Final = 60
TIMEOUT_S: Final = 90.0
_CLOSING: Final = {'"': '"', "'": "'", "`": "`", "«": "»", "“": "”", "„": "“"}


class Memory(Protocol):
    async def set_meta(self, key: str, value: str) -> None: ...


def tidy(written: str) -> str:
    """A model's answer as a name: one line, without the quotes and the period some add."""
    name = " ".join(written.split()).strip(" .")
    # Quotes around the whole of it go; ones around a word inside stay whole.
    while (end := _CLOSING.get(name[:1])) and name.find(end, 1) == len(name) - 1 > 0:
        name = name[1:-1].strip(" .")
    return name if len(name) <= NAME_CHARS else f"{name[: NAME_CHARS - 1].rstrip()}…"


class SessionNamer:
    def __init__(
        self,
        path: Path,
        memory: Memory,
        ask: Callable[[str], Awaitable[str]],
        *,
        scrub: Callable[[str], str],
        on_named: Callable[[str], None] = lambda _: None,
    ) -> None:
        self._path = path
        self._memory = memory
        self._ask = ask
        self._scrub = scrub
        self._on_named = on_named
        self._done = False

    async def prompted(self) -> None:
        """Called after a prompt is stored; names the session if nothing has yet."""
        if self._done:
            return
        self._done = True
        info = await asyncio.to_thread(read_session, self._path)
        if info is None or info.named or len(info.asked) <= SHORT_CHARS:
            return
        try:
            async with asyncio.timeout(TIMEOUT_S):
                name = tidy(self._scrub(await self._ask(info.asked)))
        except (AskFailed, TimeoutError) as error:
            log.warning("session.not_named", error=str(error))
            return
        except Exception:
            # Whatever a provider raises, the room goes on.
            log.exception("session.not_named")
            return
        if name:
            await self._memory.set_meta(NAME, name)
            self._on_named(name)
