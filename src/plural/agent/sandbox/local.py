import asyncio
import atexit
import codecs
import os
import signal
import weakref
from collections import deque
from collections.abc import Mapping
from contextlib import suppress
from pathlib import Path
from typing import Final

from plural.agent.sandbox.base import IGNORED_DIRECTORIES, DirEntry, OutputSink, ProcResult

MAX_CAPTURE_BYTES: Final = 5_000_000
# No profile or rc file: they could put back what the environment scrub took out. PATH is the
# host's own.
SHELL: Final = ("bash", "--noprofile", "--norc", "-c")
# How long a command's process group has to wind down after SIGTERM before it is killed.
TERMINATE_GRACE_S: Final = 1.0
# What a background command may print between two reads before its oldest part is dropped.
MAX_UNREAD_BYTES: Final = 1_000_000


class _TailCapture:
    def __init__(self, limit: int) -> None:
        self._limit = limit
        self._chunks: deque[bytes] = deque()
        self._size = 0
        self.omitted = 0

    def append(self, chunk: bytes) -> None:
        self._chunks.append(chunk)
        self._size += len(chunk)
        while self._size > self._limit:
            overflow = self._size - self._limit
            first = self._chunks[0]
            if len(first) <= overflow:
                self._chunks.popleft()
                removed = len(first)
            else:
                self._chunks[0] = first[overflow:]
                removed = overflow
            self._size -= removed
            self.omitted += removed

    def text(self) -> str:
        return b"".join(self._chunks).decode(errors="replace")


class LocalJob:
    """A command left running: it leads its own process group, like one `run` waits for."""

    def __init__(self, process: asyncio.subprocess.Process, on_output: OutputSink | None) -> None:
        self.sink = on_output
        self._process = process
        self._captured = _TailCapture(MAX_CAPTURE_BYTES)
        self._unread = _TailCapture(MAX_UNREAD_BYTES)
        self._task = asyncio.create_task(_collect(process, self._captured, self._feed))
        _alive.add(self)

    def _feed(self, text: str) -> None:
        self._unread.append(text.encode())
        if self.sink is not None:
            self.sink(text)

    @property
    def done(self) -> bool:
        return self._task.done()

    @property
    def exit_code(self) -> int | None:
        return self._process.returncode if self._task.done() else None

    async def wait(self, timeout: float) -> bool:
        try:
            await asyncio.wait_for(asyncio.shield(self._task), timeout)
        except TimeoutError:
            return False
        return True

    def output(self) -> tuple[str, int]:
        return self._captured.text(), self._captured.omitted

    def take_unread(self) -> tuple[str, int]:
        unread, self._unread = self._unread, _TailCapture(MAX_UNREAD_BYTES)
        return unread.text(), unread.omitted

    async def stop(self) -> None:
        if not self._task.done():
            await _stop_group(self._process)
        with suppress(Exception):
            await self._task

    def kill_now(self) -> None:
        if self._process.returncode is None:
            with suppress(ProcessLookupError):
                os.killpg(self._process.pid, signal.SIGKILL)


# Background commands lead their own sessions and would outlive Plural: end them when it exits.
_alive: "weakref.WeakSet[LocalJob]" = weakref.WeakSet()


@atexit.register
def _end_all() -> None:
    for job in list(_alive):
        job.kill_now()


class LocalBackend:
    async def start(
        self,
        command: str,
        *,
        cwd: Path,
        env: Mapping[str, str],
        on_output: OutputSink | None = None,
    ) -> LocalJob:
        process = await asyncio.create_subprocess_exec(
            *SHELL,
            command,
            cwd=cwd,
            env=dict(env),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            start_new_session=True,
        )
        return LocalJob(process, on_output)

    async def run(
        self,
        command: str,
        *,
        cwd: Path,
        env: Mapping[str, str],
        timeout: float,
        on_output: OutputSink | None = None,
    ) -> ProcResult:
        process = await asyncio.create_subprocess_exec(
            *SHELL,
            command,
            cwd=cwd,
            env=dict(env),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            start_new_session=True,
        )
        captured = _TailCapture(MAX_CAPTURE_BYTES)
        try:
            await asyncio.wait_for(_collect(process, captured, on_output), timeout)
        except TimeoutError:
            await _stop_group(process)
            return ProcResult(
                exit_code=-signal.SIGKILL,
                output=captured.text(),
                timed_out=True,
                omitted_bytes=captured.omitted,
            )
        except asyncio.CancelledError:
            await asyncio.shield(_stop_group(process))
            raise
        return ProcResult(
            exit_code=process.returncode or 0,
            output=captured.text(),
            omitted_bytes=captured.omitted,
        )

    async def read_file(self, path: Path) -> bytes:
        return await asyncio.to_thread(path.read_bytes)

    async def write_file(self, path: Path, data: bytes) -> None:
        await asyncio.to_thread(_write, path, data)

    async def list_dir(self, path: Path) -> list[DirEntry]:
        return await asyncio.to_thread(_list_dir, path)

    async def walk(self, root: Path, *, limit: int) -> list[Path]:
        return await asyncio.to_thread(_walk, root, limit)


async def _collect(
    process: asyncio.subprocess.Process, captured: _TailCapture, on_output: OutputSink | None
) -> None:
    assert process.stdout is not None
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    while chunk := await process.stdout.read(4096):
        captured.append(chunk)
        text = decoder.decode(chunk)
        if text and on_output is not None:
            on_output(text)
    tail = decoder.decode(b"", final=True)
    if tail and on_output is not None:
        on_output(tail)
    await process.wait()


async def _stop_group(process: asyncio.subprocess.Process) -> None:
    """End the command and everything it started: SIGTERM to its process group, SIGKILL after a
    short grace. The command leads its own session, so a `bash -c` pipeline dies whole."""
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGTERM)
    with suppress(TimeoutError):
        await asyncio.wait_for(process.wait(), TERMINATE_GRACE_S)
    # The leader may be gone while a child that ignored SIGTERM is not: always finish the group.
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
    await process.wait()


def _write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def _list_dir(path: Path) -> list[DirEntry]:
    return sorted(
        (DirEntry(name=p.name, is_dir=p.is_dir()) for p in path.iterdir()), key=lambda e: e.name
    )


def _walk(root: Path, limit: int) -> list[Path]:
    if root.is_file():
        return [root]
    found: list[Path] = []
    for current, directories, files in os.walk(root):
        directories[:] = sorted(d for d in directories if d not in IGNORED_DIRECTORIES)
        for name in sorted(files):
            found.append(Path(current, name))
            if len(found) >= limit:
                return found
    return found
