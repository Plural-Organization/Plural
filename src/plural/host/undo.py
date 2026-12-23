"""Puts the files the agent changed back to how they were before a prompt (ADR 0050)."""

import asyncio
import stat
from collections.abc import Awaitable, Callable, Collection, Iterable
from dataclasses import dataclass
from functools import partial
from pathlib import Path

import structlog

from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.files import read_file, write_file
from plural.agent.tools.base import FileLocks
from plural.core.errors import Conflict
from plural.protocol.events import EventRecord, PromptDequeued, RunStarted
from plural.protocol.models import DequeueReason
from plural.storage.checkpoints import Checkpoints, PutBack, digest

log = structlog.get_logger(__name__)


@dataclass(frozen=True, slots=True)
class Undone:
    # By their path from the workspace, or the whole path outside it.
    restored: tuple[str, ...]
    # Changed by someone else, or what they held was not kept.
    left: tuple[str, ...]


def given(records: Iterable[EventRecord]) -> list[str]:
    """The prompts in the order the agent was given them, which is how its changes follow each
    other: one sent into a run waits its turn."""
    prompts: dict[str, None] = {}
    for record in records:
        match record.event:
            case (
                RunStarted(prompt_id=prompt_id)
                | PromptDequeued(prompt_id=prompt_id, reason=DequeueReason.DELIVERED)
            ) if prompt_id:  # A compaction is a run without one.
                prompts[prompt_id] = None
            case _:
                pass
    return list(prompts)


class FileUndo:
    def __init__(self, folder: Path, *, workspace: Workspace, locks: FileLocks) -> None:
        self._folder = folder
        self._workspace = workspace
        self._locks = locks
        self._kept: Checkpoints | None = None
        # The list and its file are written by one at a time: calls of a turn run side by side.
        self._one = asyncio.Lock()

    async def open(self, records: Iterable[EventRecord]) -> None:
        """When the session starts, with its log so far."""
        last = next(reversed(given(records)), None)
        self._kept = await asyncio.to_thread(Checkpoints.open, self._folder, last)

    async def _with_kept[T](self, work: Callable[[Checkpoints], T]) -> T:
        async with self._one:
            if self._kept is None:
                self._kept = await asyncio.to_thread(Checkpoints.open, self._folder)
            return await asyncio.to_thread(work, self._kept)

    async def keep(
        self,
        prompt_id: str | None,
        path: Path,
        before: bytes | None,
        after: bytes,
        write: Callable[[], Awaitable[None]],
    ) -> None:
        """Around the agent's writing of a file. What it held is kept first and the change noted
        last, so a write that fails leaves no note. A disk that refuses must not stop the work."""
        if prompt_id is None or before == after:
            await write()
            return
        if before is not None:
            try:
                await self._with_kept(
                    lambda kept: kept.changed(prompt_id, path) or kept.store(before)
                )
            except OSError as error:
                log.warning("undo.not_kept", path=str(path), error=str(error))
        await write()
        await self._with_kept(lambda kept: kept.note(prompt_id, path, before, after))

    async def back_before(self, prompts: Collection[str], prompt_id: str) -> Undone:
        if await self._with_kept(lambda kept: kept.gone) in prompts:
            raise Conflict(
                "that message is too far back: earlier versions of files are kept only since a "
                "later one"
            )
        restored: list[str] = []
        left: list[str] = []
        for item in await self._with_kept(lambda kept: kept.back_before(prompts)):
            async with self._locks(item.path):
                done = await self._with_kept(partial(_put_back, item=item, prompt_id=prompt_id))
            if done is not None:
                (restored if done else left).append(self._workspace.relative(item.path))
        return Undone(tuple(restored), tuple(left))


def _put_back(kept: Checkpoints, item: PutBack, prompt_id: str) -> bool | None:
    """Whether the file was put back; None when it is as it should be already."""
    path = item.path
    try:
        # A link that has taken the file's place leads to something the agent never wrote.
        if path.resolve() != path or path.is_dir():
            return False
        now = read_file(path) if path.exists() else None
        if digest(now) == item.target:
            return None
        if not item.alone or digest(now) != item.expected:
            return False
        target = None if item.target is None else kept.contents(item.target)
        if item.target is not None and target is None:
            return False
        if now is not None and not kept.store(now):
            return False  # It would be gone for good.
        mode = None
        if target is None:
            mode = stat.S_IMODE(path.stat().st_mode)
            path.unlink()
        else:
            write_file(path, target)
            if now is None and item.mode is not None:
                path.chmod(item.mode)
        # A change like any other: a later undo starts from it.
        kept.note(prompt_id, path, now, target, mode)
    except (OSError, RuntimeError) as error:
        # RuntimeError: links that lead round in a circle.
        log.warning("undo.failed", path=str(path), error=str(error))
        return False
    return True
