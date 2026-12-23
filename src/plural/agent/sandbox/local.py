import asyncio
import atexit
import codecs
import os
import signal
import subprocess
import sys
import weakref
from collections import deque
from collections.abc import Mapping
from contextlib import suppress
from pathlib import Path
from typing import Final, Protocol

from plural.agent.sandbox.base import (
    IGNORED_DIRECTORIES,
    DirEntry,
    NoBash,
    OutputSink,
    ProcResult,
)
from plural.agent.sandbox.files import read_file, write_file

MAX_CAPTURE_BYTES: Final = 5_000_000
# No profile or rc file: they could put back what the environment scrub took out. PATH is the
# host's own.
SHELL_FLAGS: Final = ("--noprofile", "--norc", "-c")
# Where Git for Windows puts its bash, under each folder programs are installed in.
GIT_BASH: Final = ("Git", "bin", "bash.exe")
# What a command that was killed ended with: minus the number of SIGKILL, on every system.
KILLED: Final = -9
# How long a command's process group has to wind down after SIGTERM before it is killed.
TERMINATE_GRACE_S: Final = 1.0
# What a background command may print between two reads before its oldest part is dropped.
MAX_UNREAD_BYTES: Final = 1_000_000


def find_bash(environment: Mapping[str, str] | None = None, *, windows: bool | None = None) -> str:
    """The bash that runs a command.

    Anywhere but Windows that is the `bash` on PATH. Windows has none of its own, so there it is
    the one named in PLURAL_BASH, then the one Git for Windows installs, then a `bash.exe` on
    PATH. The `bash.exe` in System32 is left out: it starts WSL, which sees other files under
    other names and would run the command in another system.
    """
    environment = os.environ if environment is None else environment
    if not (sys.platform == "win32" if windows is None else windows):
        return "bash"
    if named := environment.get("PLURAL_BASH"):
        return named
    for root in ("ProgramFiles", "ProgramFiles(x86)", "LocalAppData"):
        folder = environment.get(root)
        # A per-user install of Git goes under LocalAppData\Programs.
        parts = ("Programs", *GIT_BASH) if root == "LocalAppData" else GIT_BASH
        if folder and (found := Path(folder).joinpath(*parts)).is_file():
            return str(found)
    if on_path := _bash_on_path(environment):
        return on_path
    raise NoBash(
        "Plural runs commands in bash, and found none on this computer. Install Git for "
        "Windows (https://git-scm.com/download/win), which brings one, or name a bash.exe in "
        "the PLURAL_BASH environment variable."
    )


def _bash_on_path(environment: Mapping[str, str]) -> str | None:
    """A `bash.exe` in a folder of PATH that is named in full.

    Not `shutil.which`: on Windows that looks in the current folder first, which is the
    workspace, so a `bash.exe` that came with a repository, or that a guest's run wrote, would
    be given every command. A folder of PATH that is not named in full is the same door. The
    two `bash.exe` Windows has of its own start WSL and are passed over."""
    wsl = {
        _folder(environment.get("SYSTEMROOT", r"C:\Windows"), "System32"),
        _folder(environment.get("LOCALAPPDATA", ""), "Microsoft", "WindowsApps"),
    }
    for folder in environment.get("PATH", "").split(os.pathsep):
        if not folder or not Path(folder).is_absolute() or _folder(folder) in wsl:
            continue
        if (found := Path(folder) / "bash.exe").is_file():
            return str(found)
    return None


def _folder(*parts: str) -> str:
    return os.path.normcase(os.path.normpath(os.path.join(*parts))) if parts[0] else ""


def _shell() -> tuple[str, ...]:
    return (find_bash(), *SHELL_FLAGS)


def kill_tree(pid: int, *, force: bool) -> None:
    """End a command and everything it started. On Unix the command leads a process group and
    the group is signalled. Windows has no such group, and its own `taskkill` ends the tree; it
    is always by force there, since a console program has no polite way to be asked."""
    if sys.platform == "win32":
        taskkill = Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" / "taskkill.exe"
        with suppress(OSError, subprocess.SubprocessError):
            subprocess.run(
                [str(taskkill), "/F", "/T", "/PID", str(pid)],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=10,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        return
    # macOS answers EPERM, not ESRCH, for a group that has ended and is not reaped yet.
    with suppress(ProcessLookupError, PermissionError):
        os.killpg(pid, signal.SIGKILL if force else signal.SIGTERM)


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
            await asyncio.wait({self._task}, timeout=TERMINATE_GRACE_S)
            _let_go(self._process)
        with suppress(Exception):
            await self._task

    def kill_now(self) -> None:
        # The shell may be gone while a server it left with `&` still prints here, and the reading
        # may have been cancelled, as at the end of `plural run`, while the shell lives.
        if self._process.returncode is None or not self._task.done():
            kill_tree(self._process.pid, force=True)


# Background commands lead their own sessions and would outlive Plural: end them when it exits.
_alive: "weakref.WeakSet[LocalJob]" = weakref.WeakSet()


@atexit.register
def _end_all() -> None:
    for job in list(_alive):
        job.kill_now()


class Box(Protocol):
    """Confines a command: what to run in its place, and with which environment."""

    def wrap(
        self, argv: tuple[str, ...], env: Mapping[str, str]
    ) -> tuple[tuple[str, ...], dict[str, str]]: ...


class LocalBackend:
    def __init__(self, box: Box | None = None) -> None:
        self._box = box

    async def _spawn(
        self, command: str, cwd: Path, env: Mapping[str, str]
    ) -> asyncio.subprocess.Process:
        argv, given = (*_shell(), command), dict(env)
        if self._box is not None:
            argv, given = self._box.wrap(argv, given)
        return await asyncio.create_subprocess_exec(
            *argv,
            cwd=cwd,
            env=given,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            start_new_session=True,
        )

    async def start(
        self,
        command: str,
        *,
        cwd: Path,
        env: Mapping[str, str],
        on_output: OutputSink | None = None,
    ) -> LocalJob:
        process = await self._spawn(command, cwd, env)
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
        process = await self._spawn(command, cwd, env)
        captured = _TailCapture(MAX_CAPTURE_BYTES)
        try:
            await asyncio.wait_for(_collect(process, captured, on_output), timeout)
        except TimeoutError:
            await _stop_group(process)
            return ProcResult(
                exit_code=KILLED,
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
        return await asyncio.to_thread(read_file, path)

    async def write_file(self, path: Path, data: bytes) -> None:
        await asyncio.to_thread(write_file, path, data)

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
    # In a thread: on Windows `taskkill` may take seconds, and the host's loop serves everyone.
    await asyncio.to_thread(kill_tree, process.pid, force=False)
    with suppress(TimeoutError):
        await asyncio.wait_for(process.wait(), TERMINATE_GRACE_S)
    # The leader may be gone while a child that ignored SIGTERM is not: always finish the group.
    if sys.platform != "win32":
        kill_tree(process.pid, force=True)
    with suppress(TimeoutError):
        await asyncio.wait_for(process.wait(), TERMINATE_GRACE_S)


def _let_go(process: asyncio.subprocess.Process) -> None:
    """Stop reading what the command prints. A program that made a session of its own is in no
    group we may kill, and would hold the output open for as long as it runs."""
    process._transport.close()  # pyright: ignore[reportAttributeAccessIssue, reportUnknownMemberType]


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
