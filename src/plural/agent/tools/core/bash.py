import asyncio
import os
import subprocess
import sys
from collections.abc import Callable, Coroutine
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Final

from pydantic import Field

from plural.agent.sandbox.base import Backgrounds, Job, NoBash
from plural.agent.tools.base import ToolArgs, ToolCtx, ToolError, ToolResult, ToolSpec, TypedTool
from plural.agent.tools.streaming import LineStream
from plural.agent.tools.truncation import truncate_tail
from plural.core.provenance import merge
from plural.protocol.models import BackgroundView, Provenance, ToolRisk

SAFE_ENV_KEYS: Final = ("PATH", "HOME", "LANG", "LC_ALL", "TERM", "USER", "SHELL", "TMPDIR")
# What a program on Windows needs to start at all and to find the person's folders: where the
# system is, which files run, and where home, settings and temporary files are. None is a secret.
WINDOWS_ENV_KEYS: Final = (
    "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "USERNAME",
    "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES",
    "PROGRAMFILES(X86)", "TEMP", "TMP", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
)  # fmt: skip
# How many commands may run on in the background at once; past that a slow command is stopped.
MAX_BACKGROUND: Final = 8
BOXED: Final = (
    "[it ran in the sandbox: no network, not even to this computer, no change outside the project "
    "or to files that run programs, and no reading of secrets or personal folders. If that is why "
    "it failed, run it again with outside_sandbox: true]"
)
# How long a command runs before a message somebody writes moves it to the background: most end
# sooner than that, and are worth the wait.
CALLED_AFTER_S: Final = 5.0
# How much of an ended command's output the agent is told; the rest it can run again for.
TAIL: Final = 4000
# How much of a background command the room is shown.
COMMAND_SHOWN: Final = 500


LOGIN_PATH_TIMEOUT_S: Final = 5.0
# The PATH the person's login shell sets up (nvm, cargo, pyenv), read once when the host starts:
# commands run without profile files, so they would not get it otherwise.
_login_path: str | None = None
# The read in progress: a slow profile holds up the first command, not the host's start.
_reading_login_path: asyncio.Future[str | None] | None = None


def login_path(shell: str | None = None, *, timeout: float = LOGIN_PATH_TIMEOUT_S) -> str | None:
    """The login shell's PATH, or None when it cannot be read in time. Windows has no login
    shell: there the PATH of the host is the person's own already."""
    if sys.platform == "win32":
        return None
    shell = shell or os.environ.get("SHELL") or "/bin/sh"
    try:
        done = subprocess.run(
            [shell, "-lc", 'printf "\\n%s" "$PATH"'],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            start_new_session=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    # What a profile prints comes first; the PATH is the last line.
    found = done.stdout.rsplit("\n", 1)[-1].strip()
    return found if done.returncode == 0 and found else None


def use_login_path(path: str | None) -> None:
    global _login_path, _reading_login_path
    _login_path = path
    _reading_login_path = None


def read_login_path() -> None:
    """Starts reading the login shell's PATH; the first command waits for it."""
    global _reading_login_path
    _reading_login_path = asyncio.ensure_future(asyncio.to_thread(login_path))


async def settle_login_path() -> None:
    reading = _reading_login_path
    # A read started by a host on another loop (an earlier test's) cannot be awaited here.
    if reading is not None and reading.get_loop() is asyncio.get_running_loop():
        # Shielded: a command stopped while it waits leaves the read for the next one.
        use_login_path(await asyncio.shield(reading))


def sandbox_env() -> dict[str, str]:
    keys = (*SAFE_ENV_KEYS, *WINDOWS_ENV_KEYS) if sys.platform == "win32" else SAFE_ENV_KEYS
    env = {key: value for key in keys if (value := os.environ.get(key)) is not None}
    if _login_path:
        env["PATH"] = _login_path
    return env


class BashArgs(ToolArgs):
    command: str = Field(min_length=1, description="Shell command run in the workspace root.")
    timeout_s: float = Field(
        default=120,
        gt=0,
        le=600,
        description=(
            "Seconds to wait for it (default 120, at most 600). A command still running then "
            "moves to the background instead of being stopped."
        ),
    )
    run_in_background: bool = Field(
        default=False,
        description=(
            "Start it in the background at once, for a server, a watcher, or a large download or "
            "a long build: read it with bash_output, stop it with bash_kill."
        ),
    )
    outside_sandbox: bool = Field(
        default=False,
        description=(
            "Only when a result says it ran in the sandbox and that is why it failed: run it "
            "outside, which the host is asked about."
        ),
    )
    # Shown in the room in place of the command; approvals and policies still match the command.
    description: str = Field(
        default="",
        max_length=120,
        description=(
            "A few words on what the command does, in the language of the conversation, shown to "
            'the people in the room, e.g. "Pull the repositories" or "Run the tests".'
        ),
    )


@dataclass(slots=True)
class _Shell:
    command: str
    job: Job
    # A few words on what it does, and whose run left it running.
    about: str = ""
    provenance: Provenance | None = None
    started_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    agent: bool = False


@dataclass(frozen=True, slots=True)
class Ended:
    """A background command or sub-agent that ended with nobody reading it."""

    key: str
    command: str
    about: str
    exit_code: int
    output: str
    provenance: Provenance | None
    agent: bool = False


class Shells:
    """The session's commands that run on in the background, by id: `bg_1`, `bg_2`..."""

    def __init__(self) -> None:
        self._shells: dict[str, _Shell] = {}
        self._made = 0
        # Told when one is added, ends or is let go, for a session that shows them and goes on
        # with one that ended.
        self.on_change: Callable[[], None] | None = None
        self._watching: set[asyncio.Task[None]] = set()

    def running(self) -> int:
        return sum(1 for shell in self._shells.values() if not shell.job.done)

    def add(
        self,
        command: str,
        job: Job,
        *,
        about: str = "",
        provenance: Provenance | None = None,
        agent: bool = False,
    ) -> str | None:
        if self.running() >= MAX_BACKGROUND:
            return None
        self._made += 1
        key = f"bg_{self._made}"
        self._shells[key] = _Shell(command, job, about, provenance, agent=agent)
        watch = asyncio.create_task(self._watch(key, job), name=f"shell:{key}")
        self._watching.add(watch)
        watch.add_done_callback(self._watching.discard)
        self._changed()
        return key

    def _changed(self) -> None:
        if self.on_change is not None:
            self.on_change()

    def views(self) -> tuple[BackgroundView, ...]:
        """Those still running."""
        return tuple(
            BackgroundView(
                id=key,
                command=shell.command[:COMMAND_SHOWN],
                about=shell.about,
                started_at=shell.started_at,
                agent=shell.agent,
            )
            for key, shell in self._shells.items()
            if not shell.job.done
        )

    def stop(self, key: str) -> Coroutine[None, None, None] | None:
        """What stops one for the person, or None when it has ended: the agent is not woken with
        it. It leaves the list at once and may take seconds to go."""
        shell = self._shells.pop(key, None)
        if shell is None:
            return None
        self._changed()
        return shell.job.stop()

    async def _watch(self, key: str, job: Job) -> None:
        while not await job.wait(3600):
            pass
        if key in self._shells:
            self._changed()

    def any_ended(self) -> bool:
        return any(shell.job.done for shell in self._shells.values())

    def take_ended(self, run: Provenance | None = None) -> list[Ended]:
        """Those that ended since, each told once; the agent may still have read none of it.
        For a `run` that goes on, only those it may read without coming under tighter limits."""
        ended: list[Ended] = []
        for key, shell in list(self._shells.items()):
            theirs = shell.provenance
            fits = run is None or theirs is None or merge(run, theirs) == run
            if shell.job.done and fits:
                self.forget(key)
                text, _ = shell.job.take_unread()
                code = shell.job.exit_code or 0
                # A command's end is what counts; a sub-agent's report is read whole.
                said = text if shell.agent else text[-TAIL:]
                ended.append(
                    Ended(
                        key, shell.command, shell.about, code, said, shell.provenance, shell.agent
                    )
                )
        return ended

    def get(self, key: str) -> _Shell:
        found = self._shells.get(key)
        if found is None:
            known = ", ".join(self._shells) or "none"
            raise ToolError(f"there is no background command {key}; there are: {known}")
        return found

    def forget(self, key: str) -> None:
        if self._shells.pop(key, None) is not None:
            self._changed()

    async def close(self) -> None:
        """Stop every one, when the session ends."""
        shells, self._shells = list(self._shells.values()), {}
        for watch in list(self._watching):
            watch.cancel()
        await asyncio.gather(*(shell.job.stop() for shell in shells))


async def _wait(job: Job, timeout_s: float, wanted: asyncio.Event | None) -> bool:
    """True once it ended. False after `timeout_s`, or before that when somebody writes to the
    agent, which reads it only once the call is over."""
    if wanted is None or timeout_s <= CALLED_AFTER_S:
        return await job.wait(timeout_s)
    if await job.wait(CALLED_AFTER_S):
        return True
    ending = asyncio.ensure_future(job.wait(timeout_s - CALLED_AFTER_S))
    called = asyncio.ensure_future(wanted.wait())
    try:
        await asyncio.wait({ending, called}, return_when=asyncio.FIRST_COMPLETED)
        return ending.done() and ending.result()
    finally:
        ending.cancel()
        called.cancel()
        await asyncio.gather(ending, called, return_exceptions=True)


def _body(text: str, omitted: int, ctx: ToolCtx) -> str:
    body = truncate_tail(text, full=None if omitted else ctx.outputs)
    if omitted:
        notice = f"[output truncated: {omitted} bytes omitted]"
        body = f"{notice}\n{body}" if body else notice
    return body


def _ended(body: str, code: int, ctx: ToolCtx) -> ToolResult:
    note = f"\n{BOXED}" if ctx.boxed and code != 0 else ""
    return ToolResult(f"{body}\n[exit {code}]{note}", is_error=code != 0)


def _timed_out(body: str, timeout_s: float) -> ToolResult:
    notice = (
        f"[command timed out after {timeout_s:g}s and was stopped; for long waits, "
        "poll with a short command instead of --watch]"
    )
    return ToolResult(f"{body}\n{notice}" if body else notice, is_error=True)


class BashTool(TypedTool[BashArgs]):
    spec = ToolSpec(
        name="bash",
        description=(
            "Run a shell command in the workspace. Long output keeps its last lines and is kept "
            "whole for read. One still running after timeout_s goes on in the background."
        ),
        risk=ToolRisk.EXEC,
        args_model=BashArgs,
    )

    def __init__(self, shells: Shells | None = None) -> None:
        self._shells = shells if shells is not None else Shells()

    def subject(self, args: BashArgs) -> str:
        return args.command

    async def run(self, args: BashArgs, ctx: ToolCtx) -> ToolResult:
        await settle_login_path()
        backend = ctx.backend
        if not isinstance(backend, Backgrounds):
            if args.run_in_background:
                raise ToolError("this workspace cannot run commands in the background")
            return await self._run_whole(args, ctx)
        if args.run_in_background and self._shells.running() >= MAX_BACKGROUND:
            raise ToolError(
                f"{MAX_BACKGROUND} commands already run in the background; stop one with bash_kill"
            )
        stream = LineStream(ctx.emit)
        try:
            job = await backend.start(
                args.command,
                cwd=ctx.workspace.root,
                env=sandbox_env(),
                on_output=None if args.run_in_background else stream.feed,
            )
        except NoBash as error:
            raise ToolError(str(error)) from error
        try:
            # With no room in the background it would be stopped there, so nobody calls it away.
            wanted = ctx.wanted if self._shells.running() < MAX_BACKGROUND else None
            ended = not args.run_in_background and await _wait(job, args.timeout_s, wanted)
            # It may have ended while the wait for it was being called off.
            ended = ended or (not args.run_in_background and job.done)
        except asyncio.CancelledError:
            await asyncio.shield(job.stop())
            raise
        finally:
            # From here on what it prints waits for bash_output instead of streaming to this call.
            job.sink = None
            stream.flush()
        text, omitted = job.output()
        if ended:
            code = job.exit_code or 0
            return _ended(_body(text, omitted, ctx), code, ctx)
        key = self._shells.add(
            args.command, job, about=args.description or "", provenance=ctx.provenance
        )
        if key is None:
            await job.stop()
            return _timed_out(_body(*job.output(), ctx), args.timeout_s)
        job.take_unread()
        called = not args.run_in_background and wanted is not None and wanted.is_set()
        when = (
            "started"
            if args.run_in_background
            else "still running, and somebody wrote to you: answer them now"
            if called
            else f"still running after {args.timeout_s:g}s"
        )
        notice = (
            f"[{when}; it goes on in the background as {key}. Read what it prints next with "
            "bash_output, stop it with bash_kill; you are told when it ends, so do not wait for it]"
        )
        body = _body(text, omitted, ctx) if text else ""
        return ToolResult(
            f"{body}\n{notice}" if body else notice, background=True, called_away=called
        )

    async def _run_whole(self, args: BashArgs, ctx: ToolCtx) -> ToolResult:
        stream = LineStream(ctx.emit)
        try:
            result = await ctx.backend.run(
                args.command,
                cwd=ctx.workspace.root,
                env=sandbox_env(),
                timeout=args.timeout_s,
                on_output=stream.feed,
            )
        except NoBash as error:
            raise ToolError(str(error)) from error
        finally:
            stream.flush()
        body = _body(result.output, result.omitted_bytes, ctx)
        if result.timed_out:
            return _timed_out(body, args.timeout_s)
        return _ended(body, result.exit_code, ctx)


class BashOutputArgs(ToolArgs):
    id: str = Field(min_length=1, max_length=20, description="The id bash gave it, like bg_1.")
    wait_s: float = Field(
        default=0,
        ge=0,
        le=600,
        description="Seconds to wait for it to end before reading; 0 reads at once.",
    )


class BashOutputTool(TypedTool[BashOutputArgs]):
    spec = ToolSpec(
        name="bash_output",
        description=(
            "Read what a background command printed since it was last read, and whether it ended."
        ),
        risk=ToolRisk.READ,
        args_model=BashOutputArgs,
    )

    def __init__(self, shells: Shells) -> None:
        self._shells = shells

    def subject(self, args: BashOutputArgs) -> str:
        return args.id

    async def run(self, args: BashOutputArgs, ctx: ToolCtx) -> ToolResult:
        shell = self._shells.get(args.id)
        if args.wait_s and not shell.job.done:
            await _wait(shell.job, args.wait_s, ctx.wanted)
        text, omitted = shell.job.take_unread()
        body = _body(text, omitted, ctx) if text or omitted else ""
        if shell.job.done:
            self._shells.forget(args.id)
            code = shell.job.exit_code or 0
            status, failed = f"[exit {code}]", code != 0
        else:
            status, failed = f"[{args.id} is still running]", False
        return ToolResult(
            f"{body}\n{status}" if body else status,
            is_error=failed,
            waiting=not shell.job.done,
        )


class BashKillArgs(ToolArgs):
    id: str = Field(min_length=1, max_length=20, description="The id bash gave it, like bg_1.")


class BashKillTool(TypedTool[BashKillArgs]):
    spec = ToolSpec(
        name="bash_kill",
        description="Stop a background command and everything it started.",
        risk=ToolRisk.EXEC,
        args_model=BashKillArgs,
    )

    def __init__(self, shells: Shells) -> None:
        self._shells = shells

    def subject(self, args: BashKillArgs) -> str:
        return args.id

    async def run(self, args: BashKillArgs, ctx: ToolCtx) -> ToolResult:
        shell = self._shells.get(args.id)
        await shell.job.stop()
        self._shells.forget(args.id)
        text, omitted = shell.job.take_unread()
        notice = f"[{args.id} stopped]"
        body = _body(text, omitted, ctx) if text or omitted else ""
        return ToolResult(f"{body}\n{notice}" if body else notice)
