"""Keeps a session continued from another agent (Claude Code, Codex, pi) in step with it.

The person may go on in either: what they and that agent say there comes into the Plural session
while its own agent is idle. One way only, since the other agent's files are never written to.
"""

import asyncio
import time
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Final

import structlog

from plural.host.inbox import ForeignNews
from plural.security.secrets import Redactor
from plural.storage.imports import IMPORTED_AS_OF, IMPORTED_FROM, Foreign, find_one, news
from plural.storage.sqlite_store import SqliteEventStore

log = structlog.get_logger(__name__)

POLL_S: Final = 3.0
# A turn whose file does not say it ended is taken once nothing was written for this long.
QUIET_S: Final = 60.0


class Follower:
    def __init__(self, home: Path, foreign: str, since: datetime, redactor: Redactor) -> None:
        self._home = home
        self._foreign = foreign
        self._redactor = redactor
        self.since = since
        self._item: Foreign | None = None
        # The file's time of change when all of it was taken, and when its turn was found open.
        self._taken: int | None = None
        self._open: int | None = None
        # The session is not on this computer: deleted, or the room was handed over to another one.
        self._gone = False

    @classmethod
    async def of(cls, store: SqliteEventStore, home: Path, redactor: Redactor) -> "Follower | None":
        """The follower of the session `store` keeps, if it was continued from another agent."""
        foreign = await store.meta(IMPORTED_FROM)
        # A session imported before this was kept holds what there was when it was made.
        since = await store.meta(IMPORTED_AS_OF) or await store.meta("created_at")
        if foreign is None or since is None or await store.meta("forked_from"):
            return None
        return cls(home, foreign, datetime.fromisoformat(since), redactor)

    async def run(self, put: Callable[[ForeignNews], None], ready: Callable[[], bool]) -> None:
        """Looks for news while `ready`: the agent here is idle and the room is the host's own."""
        while True:
            if ready():
                try:
                    found = await asyncio.to_thread(self.look)
                except OSError:
                    # The agent moved or removed its file: it is looked up again.
                    self._item, found = None, None
                except Exception:
                    log.exception("follow.failed", session=self._foreign)
                    return
                if self._gone:
                    return
                if found is not None:
                    put(found)
            await asyncio.sleep(POLL_S)

    def look(self) -> ForeignNews | None:
        if self._item is None:
            self._item = find_one(self._home, self._foreign)
            if self._item is None:
                self._gone = True
                return None
        changed = self._item.path.stat().st_mtime_ns
        quiet = time.time() - changed / 1e9 >= QUIET_S
        if changed == self._taken or (changed == self._open and not quiet):
            return None
        found = news(self._item, self._redactor, self.since)
        if not found.settled and not quiet:
            self._open = changed
            return None
        if not found.exchanges:
            self._taken = changed
            return None
        return ForeignNews(found, since=self.since, changed=changed)

    def took(self, message: ForeignNews) -> None:
        self.since = message.news.as_of or self.since
        self._taken = message.changed
