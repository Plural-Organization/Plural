"""`plural run`: one task without a window, for scripts and CI.

The answer goes to stdout and everything else to stderr, so it can be piped. Nobody is there to be
asked: what the chosen mode does not allow is refused, and named at the end."""

import asyncio
import json
import os
import signal
import socket
import sys
from contextlib import suppress
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, Final

import typer

from plural import __version__
from plural.host.config import HostSettings
from plural.protocol.models import (
    ApprovalDecision,
    PermissionMode,
    RunEndReason,
    SessionState,
    SpanStatus,
)

if TYPE_CHECKING:
    from plural.agent.providers.base import LLMProvider

FAILED: Final = 1
TIMED_OUT: Final = 124
# What ends a job or closes a terminal, where the system has it. Ctrl+C is asyncio's own.
ENDING: Final = tuple(
    number for name in ("SIGTERM", "SIGHUP") if (number := getattr(signal, name, None)) is not None
)


class Allow(StrEnum):
    NOTHING = "nothing"
    EDITS = "edits"
    SANDBOX = "sandbox"
    ALL = "all"


MODES: Final = {
    Allow.NOTHING: PermissionMode.DEFAULT,
    Allow.EDITS: PermissionMode.ACCEPT_EDITS,
    Allow.SANDBOX: PermissionMode.SANDBOX,
    Allow.ALL: PermissionMode.AUTO,
}


@dataclass(slots=True)
class Outcome:
    room: str = ""
    # What the agent said last: its answer.
    text: str = ""
    reason: RunEndReason = RunEndReason.ERROR
    error: str | None = None
    refused: list[str] = field(default_factory=list[str])
    # Set when the task was cut off: the last run may have ended well before that.
    cut_off: int | None = None

    @property
    def code(self) -> int:
        if self.cut_off is not None:
            return self.cut_off
        return 0 if self.reason is RunEndReason.STOP else FAILED

    def cut(self, code: int, why: str, reason: RunEndReason = RunEndReason.ABORTED) -> None:
        self.cut_off, self.error, self.reason = code, why, reason

    def as_json(self) -> str:
        return json.dumps(
            {
                "session": self.room,
                "result": self.text,
                "ok": self.code == 0,
                "reason": self.reason.value,
                "error": self.error,
                "refused": self.refused,
            },
            ensure_ascii=False,
        )


def _say(line: str) -> None:
    print(line, file=sys.stderr, flush=True)


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _end_on_signals(received: list[int]) -> None:
    """A signal that ends this process stops the task first, so nothing it started outlives it."""
    loop, task = asyncio.get_running_loop(), asyncio.current_task()

    def stop(number: int) -> None:
        if task is not None and not received:
            received.append(number)
            task.cancel()

    for number in ENDING:
        # One ignored, as nohup ignores the end of the terminal, stays ignored.
        if signal.getsignal(number) is not signal.SIG_IGN:
            with suppress(NotImplementedError):  # Windows
                loop.add_signal_handler(number, stop, number)


def _idle(state: SessionState) -> bool:
    return state.run is None and not state.queue and not state.background


def with_agent(settings: HostSettings) -> HostSettings:
    """The settings with the agent this computer is set up with, when the environment names none.
    The demo agent does no work, so it only answers a task when it was asked for by name."""
    if settings.resolved_provider() != "fake" or settings.provider is not None:
        return settings
    from plural.agent_setup import AgentSetup, AgentSetupError
    from plural.agent_setup.store import DEFAULT_PRESET
    from plural.host.control import settings_for
    from plural.host.providers import ConfigError

    setup = AgentSetup(settings.state_dir)
    choice = setup.current()
    if choice.preset == DEFAULT_PRESET and setup.store.chosen() is None:
        raise ConfigError(
            "no agent is set up on this computer: pick one with plural agent use <provider> "
            "(plural agent list shows them), or set a key such as ANTHROPIC_API_KEY"
        )
    try:
        return settings_for(settings, setup.config(choice))
    except AgentSetupError as error:
        raise ConfigError(str(error)) from error


async def carry_out(
    settings: HostSettings,
    task: str,
    allow: Allow,
    outcome: Outcome,
    *,
    provider: "LLMProvider | None" = None,
) -> None:
    """Runs the task to its end: a command the agent left in the background wakes it again when it
    is over, so the end is the run after which nothing is left. `outcome` is told as it goes, for
    a task that is cut off."""
    from plural.client.reconnect import JoinLink, SessionClient
    from plural.host.bootstrap import build_host
    from plural.protocol.commands import (
        ApprovalRespond,
        ClientInfo,
        PermissionModeSet,
        PromptSubmit,
        QuestionAnswer,
        TraceGet,
    )
    from plural.protocol.events import (
        ApprovalRequested,
        BackgroundChanged,
        MessageEnded,
        PromptAccepted,
        QuestionAsked,
        RunEnded,
        RunStarted,
        SessionWelcome,
        ToolStarted,
        TraceFound,
    )

    host = await build_host(settings, provider=provider)
    own_mode = host.actor.state.permission_mode
    outcome.room = host.room
    serving = asyncio.create_task(host.serve())
    client = SessionClient(
        JoinLink.parse(host.host_link),
        name=settings.host_name,
        client=ClientInfo(kind="cli", version=__version__),
    )
    # Commands wait for their answer, which comes through the loop below: never awaited in it.
    sending: set[asyncio.Task[None]] = set()
    unsent: asyncio.Future[None] = asyncio.get_running_loop().create_future()

    def send(*commands: Any) -> None:
        async def each() -> None:
            try:
                for command in commands:
                    await client.send(command)
            except Exception as error:
                if not unsent.done():
                    unsent.set_exception(error)

        sending.add(asyncio.create_task(each()))

    async def follow() -> None:
        prompt_id: str | None = None
        run_id: str | None = None
        asked = False
        async for event in client.events():
            match event:
                case SessionWelcome() if not asked:
                    asked = True
                    send(PermissionModeSet(mode=MODES[allow]), PromptSubmit(text=task))
                case PromptAccepted() if prompt_id is None and asked:
                    prompt_id = event.prompt_id
                case RunStarted() if run_id is not None or event.prompt_id == prompt_id:
                    run_id = event.run_id
                case ToolStarted(call=call) if run_id is not None:
                    _say(f"· {call.name} {call.subject}"[:200])
                case ApprovalRequested(approval=approval):
                    outcome.refused.append(f"{approval.call.name} {approval.call.subject}".strip())
                    send(ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.REJECT))
                case QuestionAsked(question=question):
                    send(QuestionAnswer(question_id=question.id))
                case MessageEnded(text=text) if event.run_id == run_id and text.strip():
                    outcome.text = text
                case RunEnded() if run_id is not None and event.run_id == run_id:
                    outcome.reason, outcome.error = event.reason, event.error
                    send(TraceGet(run_id=run_id))
                case BackgroundChanged(commands=()) if run_id is not None:
                    send(TraceGet(run_id=run_id))
                # The host answers only once it is done with what it did before, the start of
                # another run included: a room that is idle by then stays so.
                case TraceFound(spans=spans):
                    # What the rules refused without asking stands only here.
                    for span in spans:
                        said = f"{span.name} {span.detail}".strip()
                        if span.status is SpanStatus.DENIED and not any(
                            line.startswith(said) for line in outcome.refused
                        ):
                            outcome.refused.append(said)
                    if _idle(client.projection.state):
                        return
                case _:
                    pass

    following = asyncio.create_task(follow())
    try:
        # A command the host does not take, or a host that fails, sends no event to wait for.
        first, _ = await asyncio.wait(
            (following, serving, unsent), return_when=asyncio.FIRST_COMPLETED
        )
        for ended in first:
            ended.result()
    finally:
        # Nobody waits for the commands any more: one that fails as the connection closes would be
        # an error never read, which asyncio prints with a traceback under the report.
        if not unsent.cancel():
            unsent.exception()
        for left in (following, *sending, serving):
            left.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await left
        if own_mode is not MODES[allow]:
            await host.actor.restore_permission_mode(own_mode)
        await host.close()


def run(
    task: Annotated[str, typer.Argument(help="What to do; - reads it from standard input.")],
    workspace: Annotated[
        Path | None, typer.Option(help="Project directory; this folder without it.")
    ] = None,
    allow: Annotated[
        Allow,
        typer.Option(
            help="What the agent may do unasked: nothing (it reads), edits (it changes files "
            "too), sandbox (commands too, with no network and no change outside the project; on "
            "a Mac), all (any command). The rest is refused."
        ),
    ] = Allow.NOTHING,
    room: Annotated[str | None, typer.Option(help="Go on with this session.")] = None,
    timeout: Annotated[float, typer.Option(help="Give up after this many minutes.")] = 30,
    machine: Annotated[
        bool, typer.Option("--json", help="Print one JSON object instead of the answer.")
    ] = False,
) -> None:
    """Do one task without a window, print the answer and quit."""
    if allow is Allow.SANDBOX and sys.platform != "darwin":
        raise typer.BadParameter("the sandbox works on a Mac only")
    from plural.agent_setup import AgentSetupError
    from plural.cli.main import configure_logging, saved_workspace
    from plural.client.connection import CommandRejected
    from plural.host.providers import ConfigError
    from plural.host.system import computer_user
    from plural.protocol.commands import MAX_PROMPT_CHARS
    from plural.storage.session_lock import SessionBusy
    from plural.storage.sessions import session_path

    # Bytes that are not text, in a diff for one, are no reason to refuse the rest.
    raw = sys.stdin.buffer.read() if task == "-" else os.fsencode(task)
    text = raw.decode("utf-8", errors="replace")
    if not text.strip():
        raise typer.BadParameter("the task is empty")
    outcome = Outcome()
    received: list[int] = []

    async def within(settings: HostSettings) -> None:
        _end_on_signals(received)
        async with asyncio.timeout(timeout * 60):
            await carry_out(with_agent(settings), text, allow, outcome)

    # Every way this can go wrong ends in the same report: a script reads one object, always.
    try:
        if len(text) > MAX_PROMPT_CHARS:
            raise ValueError(
                f"the task is longer than {MAX_PROMPT_CHARS} characters: put it in a file in the "
                "project and name that file"
            )
        options: dict[str, Any] = {"port": _free_port()}
        if "PLURAL_HOST_NAME" not in os.environ:
            options["host_name"] = computer_user()
        if room is not None:
            session_path(HostSettings().state_dir, room)  # refuses what is not a session id
            options["room"] = room
        folder = workspace or (saved_workspace(room) if room is not None else None)
        if folder is not None:
            options["workspace"] = folder
        # On this computer only: a task in a script is never shared.
        settings = HostSettings(**options).model_copy(update={"relay_url": None, "mcp_url": None})
        configure_logging(settings.state_dir / "logs" / "run.log")
        asyncio.run(within(settings))
    except KeyboardInterrupt:
        outcome.cut(128 + signal.SIGINT, "stopped")
    except asyncio.CancelledError:
        outcome.cut(128 + received[0], f"stopped by {signal.Signals(received[0]).name}")
    except TimeoutError:
        outcome.cut(TIMED_OUT, f"gave up after {timeout:g} minutes")
    except (
        AgentSetupError,
        CommandRejected,
        ConfigError,
        LookupError,
        OSError,
        SessionBusy,
        ValueError,
    ) as error:
        outcome.cut(FAILED, str(error), RunEndReason.ERROR)
    except Exception as error:
        # One line for whoever reads the report; the whole of it is in the log.
        import structlog

        structlog.get_logger(__name__).exception("run.failed")
        outcome.cut(FAILED, f"{type(error).__name__}: {error}", RunEndReason.ERROR)
    if machine:
        print(outcome.as_json())
    elif outcome.text:
        print(outcome.text)
    for refused in outcome.refused:
        _say(f"refused: {refused}")
    if outcome.refused:
        _say("Allow more with --allow edits or --allow all.")
    if outcome.error:
        _say(outcome.error)
    raise typer.Exit(outcome.code)
