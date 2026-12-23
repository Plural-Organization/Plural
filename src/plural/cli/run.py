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
from plural.protocol.models import ApprovalDecision, PermissionMode, RunEndReason, SessionState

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

    @property
    def code(self) -> int:
        return 0 if self.reason is RunEndReason.STOP else FAILED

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
    settings: HostSettings, task: str, allow: Allow, *, provider: "LLMProvider | None" = None
) -> Outcome:
    """Runs the task to its end: a command the agent left in the background wakes it again when it
    is over, so the end is the run after which nothing is left."""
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
    outcome = Outcome(room=host.room)
    serving = asyncio.create_task(host.serve())
    client = SessionClient(
        JoinLink.parse(host.host_link),
        name=settings.host_name,
        client=ClientInfo(kind="cli", version=__version__),
    )
    # Commands wait for their answer, which comes through the loop below: never awaited in it.
    sending: set[asyncio.Task[None]] = set()

    def send(*commands: Any) -> None:
        async def each() -> None:
            for command in commands:
                await client.send(command)

        sending.add(asyncio.create_task(each()))

    prompt_id: str | None = None
    run_id: str | None = None
    asked = False
    try:
        async for event in client.events():
            for done in [task for task in sending if task.done()]:
                sending.discard(done)
                done.result()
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
                case TraceFound() if _idle(client.projection.state):
                    break
                case _:
                    pass
    finally:
        for left in (*sending, serving):
            left.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await left
        if own_mode is not MODES[allow]:
            await host.actor.restore_permission_mode(own_mode)
        await host.close()
    return outcome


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
    text = sys.stdin.read() if task == "-" else task
    if not text.strip():
        raise typer.BadParameter("the task is empty")
    if allow is Allow.SANDBOX and sys.platform != "darwin":
        raise typer.BadParameter("the sandbox works on a Mac only")
    from plural.cli.main import configure_logging, saved_workspace
    from plural.host.providers import ConfigError
    from plural.host.system import computer_user
    from plural.storage.session_lock import SessionBusy

    options: dict[str, Any] = {"port": _free_port()}
    if "PLURAL_HOST_NAME" not in os.environ:
        options["host_name"] = computer_user()
    if room is not None:
        options["room"] = room
    folder = workspace or (saved_workspace(room) if room is not None else None)
    if folder is not None:
        options["workspace"] = folder
    # On this computer only: a task in a script is never shared.
    settings = HostSettings(**options).model_copy(update={"relay_url": None, "mcp_url": None})
    configure_logging(settings.state_dir / "logs" / "run.log")

    received: list[int] = []

    async def within() -> Outcome:
        _end_on_signals(received)
        async with asyncio.timeout(timeout * 60):
            return await carry_out(with_agent(settings), text, allow)

    try:
        outcome = asyncio.run(within())
    except asyncio.CancelledError:
        raise typer.Exit(128 + received[0]) from None
    except TimeoutError:
        _say(f"gave up after {timeout:g} minutes")
        raise typer.Exit(TIMED_OUT) from None
    except (ConfigError, SessionBusy) as error:
        _say(str(error))
        raise typer.Exit(FAILED) from error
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
