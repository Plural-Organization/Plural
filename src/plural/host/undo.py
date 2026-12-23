"""Puts the files the agent changed back to how they were before a prompt (ADR 0050)."""

import asyncio
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass
from functools import partial
from pathlib import Path

import structlog

from plural.agent.sandbox.base import Workspace
from plural.agent.tools.base import FileLocks
from plural.storage.checkpoints import Checkpoints, PutBack, digest

log = structlog.get_logger(__name__)


@dataclass(frozen=True, slots=True)
class Undone:
    # By their path from the workspace, or the whole path outside it.
    restored: tuple[str, ...]
    # Changed by someone else, or what they held was not kept.
    left: tuple[str, ...]


class FileUndo:
    def __init__(
        self,
        folder: Path,
        *,
        workspace: Workspace,
        locks: FileLocks,
        prompt_id: Callable[[], str | None],
    ) -> None:
        self._folder = folder
        self._workspace = workspace
        self._locks = locks
        self._prompt_id = prompt_id
        self._kept: Checkpoints | None = None
        # The list and its file are written by one at a time: calls of a turn run side by side.
        self._one = asyncio.Lock()

    async def _with_kept[T](self, work: Callable[[Checkpoints], T]) -> T:
        async with self._one:
            if self._kept is None:
                self._kept = await asyncio.to_thread(Checkpoints.open, self._folder)
            return await asyncio.to_thread(work, self._kept)

    async def keep(
        self,
        path: Path,
        before: bytes | None,
        after: bytes,
        write: Callable[[], Awaitable[None]],
    ) -> None:
        """Around the agent's writing of a file. What it held is kept first and the change noted
        last, so a write that fails leaves no note. A disk that refuses must not stop the work."""
        prompt_id = self._prompt_id()
        if prompt_id is None or before == after:
            await write()
            return
        if before is not None:
            try:
                await self._with_kept(lambda kept: kept.store(before))
            except OSError as error:
                log.warning("undo.not_kept", path=str(path), error=str(error))
        await write()
        try:
            await self._with_kept(lambda kept: kept.note(prompt_id, path, before, after))
        except OSError as error:
            log.warning("undo.not_noted", path=str(path), error=str(error))

    async def back_before(self, prompts: Collection[str], prompt_id: str) -> Undone:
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
        now = path.read_bytes() if path.exists() else None
        if digest(now) == item.target:
            return None
        if not item.alone or digest(now) != item.expected:
            return False
        target = None if item.target is None else kept.contents(item.target)
        if item.target is not None and target is None:
            return False
        if now is not None and not kept.store(now):
            return False  # It would be gone for good.
        if target is None:
            path.unlink()
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(target)
        # A change like any other: a later undo starts from it.
        kept.note(prompt_id, path, now, target)
    except OSError as error:
        log.warning("undo.failed", path=str(path), error=str(error))
        return False
    return True
