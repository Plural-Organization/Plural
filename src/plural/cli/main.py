import asyncio
import contextlib
import json
import os
import sqlite3
import sys
from collections.abc import Callable, Mapping
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, Final, cast

import typer

from plural import __version__
from plural.cli.copies import copies_of
from plural.cli.format import ago
from plural.cli.lazy import LazyCommand, LazyGroup
from plural.host.config import (
    DEFAULT_ACCOUNTS_URL,
    DEFAULT_MCP_URL,
    DEFAULT_RELAY_URL,
    HostSettings,
)
from plural.protocol.envelope import PROTOCOL_VERSION
from plural.protocol.hub import RoomVisibility
from plural.protocol.models import AdmissionMode, ChatMode, PromptMode
from plural.relay.limits import RelayLimits
from plural.security.processes import keep_children_windowless, leave_a_console_nobody_reads
from plural.storage.session_lock import SessionBusy
from plural.storage.sessions import (
    check_free,
    delete_session,
    hub_channel,
    list_sessions,
    read_session,
    session_path,
)

if TYPE_CHECKING:
    from plural.host.bootstrap import Host


class _Group(LazyGroup):
    """These commands pull in accounts, agent setup and the bridge: loaded when run."""

    lazy: ClassVar[Mapping[str, LazyCommand]] = {
        "login": LazyCommand(
            "plural.cli.account",
            "login",
            "Link this computer to your Plural account, and start the daemon the web page "
            "talks to.",
        ),
        "stop": LazyCommand(
            "plural.cli.stop",
            "stop",
            "Stop every Plural process on this computer: the daemon, rooms, relays, agents "
            "and tools.",
        ),
        "logout": LazyCommand(
            "plural.cli.account",
            "logout",
            "Forget the account on this computer. Remove it on the web to end its access.",
        ),
        "whoami": LazyCommand(
            "plural.cli.account", "whoami", "Show the account this computer is linked to."
        ),
        "relay-report": LazyCommand(
            "plural.cli.relay_report",
            "relay_report",
            "Who used a relay, who came back and who brought someone else.",
        ),
        "run": LazyCommand(
            "plural.cli.run",
            "run",
            "Do one task without a window, print the answer and quit: for scripts and CI.",
        ),
        "agent": LazyCommand("plural.cli.agent", "agent_app"),
        "remote": LazyCommand("plural.cli.remote", "remote_app"),
        "bridge": LazyCommand(
            "plural.cli.bridge", "bridge_app", "Talk to your sessions from a chat app."
        ),
    }


app = typer.Typer(name="plural", no_args_is_help=True, add_completion=False, cls=_Group)


def _show_version(value: bool) -> None:
    if value:
        print(__version__)
        raise typer.Exit


@app.callback()
def _plural(
    version: Annotated[
        bool,
        typer.Option(
            "--version", callback=_show_version, is_eager=True, help="Show the version and exit."
        ),
    ] = False,
) -> None:
    """Plural: your team and its agents in one room. Start one with `plural host`."""
    # Behind the desktop app on Windows, nothing the engine starts may open a console window.
    leave_a_console_nobody_reads()
    keep_children_windowless()


class _LazyConsole:
    """The rich console, built when something is first printed: importing rich costs startup."""

    _real: Any = None

    def __getattr__(self, name: str) -> Any:
        if _LazyConsole._real is None:
            from rich.console import Console

            _LazyConsole._real = Console()
        return getattr(_LazyConsole._real, name)


console: Any = _LazyConsole()


def _say_error(text: str) -> None:
    """On stderr, where the daemon and the terminal client read why a host stopped at start."""
    if not sys.stderr.isatty():
        print(text, file=sys.stderr, flush=True)
        return
    from rich.console import Console

    Console(stderr=True).print(f"[red]{escape(text)}[/red]", highlight=False)


def escape(text: str) -> str:
    from rich.markup import escape as rich_escape

    return rich_escape(text)


DEFAULT_LIMITS = RelayLimits()


@app.command()
def host(
    workspace: Annotated[
        Path | None, typer.Option(help="Project directory the agent works in.")
    ] = None,
    # Internal: the daemon names the project a session in a worktree was cut from.
    notes_in: Annotated[Path | None, typer.Option(hidden=True)] = None,
    bind: Annotated[
        str | None, typer.Option(help="Address a --local room listens on.", hidden=True)
    ] = None,
    port: Annotated[int | None, typer.Option(help="Port a --local room listens on.")] = None,
    # Internal: the daemon and tests point a host at a relay of their own; people use ours.
    relay: Annotated[str | None, typer.Option(hidden=True)] = None,
    local: Annotated[
        bool, typer.Option("--local", help="Stay on this machine: no relay, direct mode.")
    ] = False,
    relay_on_request: Annotated[
        bool,
        typer.Option(
            "--relay-on-request",
            help="Stay off the relay until the room is opened to others.",
        ),
    ] = False,
    mcp_url: Annotated[
        str | None,
        typer.Option(help="MCP gateway that lets Claude, ChatGPT or Grok send chats here."),
    ] = None,
    room: Annotated[str | None, typer.Option(help="Resume an existing room.")] = None,
    title: Annotated[str | None, typer.Option(help="Name of this session.")] = None,
    import_from: Annotated[
        str | None,
        typer.Option(
            "--import",
            help="Start from a session of another agent: claude, or claude:<id start>.",
        ),
    ] = None,
    name: Annotated[str | None, typer.Option(help="Host display name.")] = None,
    prompts: Annotated[
        PromptMode | None,
        typer.Option(help="open: participants prompt directly; review: the host approves them."),
    ] = None,
    chat: Annotated[
        ChatMode | None,
        typer.Option(
            help="mention: the agent answers @plrl and reads the rest as chat; all: every message."
        ),
    ] = None,
    admission: Annotated[
        AdmissionMode | None,
        typer.Option(help="approve: the host lets in whoever uses the room link; open: anyone."),
    ] = None,
    channel: Annotated[
        str | None,
        typer.Option(
            "--channel",
            help="Share this room in a channel of your organization. Without it it is private.",
        ),
    ] = None,
    audience: Annotated[
        RoomVisibility | None,
        typer.Option(help="With --channel: open to all there, private (ask to join) or hidden."),
    ] = None,
    organization: Annotated[
        str | None,
        typer.Option(help="The organization a private room is listed under on this computer."),
    ] = None,
    takeover: Annotated[
        str | None,
        typer.Option(
            "--takeover",
            help="Take over the host of a room it was offered you in: your own link to the room.",
        ),
    ] = None,
    machine: Annotated[
        bool,
        typer.Option(
            "--json", help="Print one JSON line when ready, log to a file, quit when stdin closes."
        ),
    ] = False,
) -> None:
    given: dict[str, Any] = {
        "workspace": workspace,
        "bind_host": bind,
        "port": port,
        "mcp_url": mcp_url,
        "room": room,
        "title": title,
        "import_from": import_from,
        "takeover": takeover,
        "host_name": name,
        "prompt_mode": prompts,
        "chat_mode": chat,
        "admission": admission,
    }
    options = {key: value for key, value in given.items() if value is not None}
    # Always given, None too: neither is ever picked up from the environment.
    options["notes_in"] = notes_in
    options["channel"] = channel
    options["audience"] = audience
    options["organization"] = organization
    options["relay_on_request"] = relay_on_request
    if relay is not None:
        options["relay_url"] = relay
    if audience is not None and channel is None:
        raise typer.BadParameter("--audience is for a room shared with --channel")
    if local and channel is not None:
        raise typer.BadParameter("a room that stays on this computer cannot be shared")
    if room is not None and workspace is None and "PLURAL_WORKSPACE" not in os.environ:
        try:
            options["workspace"] = saved_workspace(room)
        except (ValueError, LookupError) as error:
            _say_error(str(error))
            raise typer.Exit(2 if isinstance(error, ValueError) else 1) from error
    if name is None and "PLURAL_HOST_NAME" not in os.environ:
        from plural.host.system import computer_user

        options["host_name"] = computer_user()
    settings = HostSettings(**options)
    # A person's own link, from the daemon: not for the commands this host's agent runs.
    os.environ.pop("PLURAL_TAKEOVER", None)
    if local:
        settings = settings.model_copy(update={"relay_url": None, "mcp_url": None})
    else:
        # Our relay; PLURAL_RELAY_URL is only for development and tests against a local one.
        settings = settings.model_copy(
            update={
                "relay_url": settings.relay_url or DEFAULT_RELAY_URL,
                "mcp_url": settings.mcp_url or DEFAULT_MCP_URL,
            }
        )
    from plural.host.account_gate import AccountRequired
    from plural.host.handover import HandedAway
    from plural.host.providers import ConfigError
    from plural.host.takeover import TakeoverError

    try:
        asyncio.run(_host(settings, machine=machine))
    except HandedAway:
        # Not a failure: the room has another host now, and this one is done with it.
        if machine:
            print(json.dumps({"type": "handed_over"}), flush=True)
        else:
            console.print("This room has another host now. You are a participant in it.")
    except (AccountRequired, ConfigError, TakeoverError) as error:
        _say_error(str(error))
        raise typer.Exit(1) from error
    except Exception as error:
        if not machine:
            raise
        # One line for the person who sees it in the app; the whole of it is in the host's log.
        import structlog

        structlog.get_logger(__name__).exception("host.failed")
        _say_error(f"{type(error).__name__}: {error}")
        raise typer.Exit(1) from error


# What a warm host has loaded before it knows its room. The last two are what a host loads late, and
# most of its start: the code sandbox with its agent library, and the MCP client.
WARMED: Final = (
    "plural.host.account_gate",
    "plural.host.bootstrap",
    "plural.host.control",
    "plural.host.hub",
    "plural.host.takeover",
    "plural.agent.providers.code_mode",
    "mcp",
)


@app.command(hidden=True)
def warm() -> None:
    """Load what a host needs, then wait for the daemon to say which host to be.

    The daemon keeps one of these idle, so a new room skips the interpreter and import start. The
    first line on stdin is a JSON list of arguments, `["host", "--json", ...]`; the rest of stdin is
    then the host's own (control lines, and the end that stops it). Closing stdin first just exits.
    """
    import importlib

    for module in WARMED:
        importlib.import_module(module)

    line = bytearray()
    # One byte at a time from the descriptor: nothing past the newline may be read into a buffer.
    while not line.endswith(b"\n"):
        byte = os.read(0, 1)
        if not byte:
            return
        line += byte
    parsed: object = json.loads(line)
    arguments = (
        [str(item) for item in cast("list[object]", parsed)] if isinstance(parsed, list) else []
    )
    if not arguments or arguments[0] != "host":
        raise typer.Exit(2)
    app(args=arguments, prog_name="plural")


def _progress(machine: bool) -> "Callable[[str], None]":
    """Where a takeover says what it is doing: stderr, so the JSON line on stdout stays clean."""

    def say(text: str) -> None:
        print(text, file=sys.stderr, flush=True)

    return say if machine else console.print


async def _reached_by_others(settings: HostSettings) -> bool:
    """A room others come to is on the relay from the start: one shown in a channel, one being
    taken over, and one that was open to them when it last ran."""
    from plural.storage.sessions import read_session, session_path

    if settings.channel or settings.takeover:
        return True
    if settings.room is None:
        return False
    path = session_path(settings.state_dir, settings.room)
    info = await asyncio.to_thread(read_session, path)
    return info is not None and (info.shared or info.open)


def saved_workspace(room: str) -> Path:
    """The folder a saved session works in. Raises `ValueError` for what is not a session id, and
    `LookupError` when there is no such session or its folder is gone."""
    path = session_path(HostSettings().state_dir, room)
    info = read_session(path) if path.exists() else None
    if info is None:
        raise LookupError(f"There is no session {room}. List them with plural sessions.")
    if info.workspace is None:
        return Path.cwd()
    folder = Path(info.workspace)
    if not folder.is_dir():
        raise LookupError(
            f"The folder of this session is gone: {folder}. "
            "Pass --workspace to continue it somewhere else."
        )
    return folder


def ready_line(
    room: str,
    guest_link: str,
    host_link: str,
    import_url: str | None = None,
    notes: list[str] | None = None,
    local_link: str = "",
) -> str:
    return json.dumps(
        {
            "type": "ready",
            "room": room,
            "guest_link": guest_link,
            "host_link": host_link,
            "local_link": local_link,
            "import_url": import_url,
            "version": __version__,
            "protocol": PROTOCOL_VERSION,
            # Only a host that took a room over has any, so the line is the same for the others.
            **({"notes": notes} if notes else {}),
        }
    )


def plain_links(room: str, guest_link: str, host_link: str) -> str:
    return "\n".join(
        (
            f"room {room}",
            f"room link (the host lets people in): {guest_link}",
            f"host link: {host_link}",
        )
    )


async def _host(settings: HostSettings, *, machine: bool) -> None:
    from plural.host.account import AccountStore
    from plural.host.account_gate import AccountRequired, ensure_signed_in
    from plural.host.bootstrap import build_host
    from plural.host.takeover import Takeover

    configure_logging(settings.state_dir / "logs" / "host.log" if machine else None)
    taking = (
        Takeover(settings.takeover, settings, notice=_progress(machine))
        if settings.takeover
        else None
    )
    plural_host = None
    try:
        if taking is not None:
            settings = await taking.receive()
        if settings.relay_on_request and await _reached_by_others(settings):
            settings = settings.model_copy(update={"relay_on_request": False})
        if not settings.relay_on_request:
            await ensure_signed_in(settings)
        if settings.channel and await AccountStore(settings.state_dir).certificate() is None:
            raise AccountRequired("sharing a room needs this computer signed in: run plural login")
        plural_host = await build_host(settings)
        if taking is not None:
            await taking.finish(plural_host)
    except BaseException:
        if taking is not None:
            if plural_host is not None:
                await plural_host.close()
            await taking.abort()
        raise
    room_link = plural_host.room_link.link
    shown = plural_host.shown
    # Said before the room is announced, so whoever started it learns that it is not shared.
    unshown = await shown.step() if shown is not None else None
    notes = [*(taking.notes if taking is not None else []), *([unshown] if unshown else [])]
    if unshown and not machine:
        console.print(f"[yellow]{unshown}[/yellow]", highlight=False)
    if machine:

        def say_ready() -> None:
            print(
                ready_line(
                    plural_host.room,
                    room_link,
                    plural_host.host_link,
                    plural_host.import_url,
                    notes,
                    plural_host.local_link,
                ),
                flush=True,
            )

        if taking is None:
            say_ready()
        else:
            # A person sent to this host's address must not arrive before the relay gives it the
            # room: the old host would still answer there, and refuse this host's token.
            plural_host.announce = say_ready
    elif console.is_terminal:
        from rich.panel import Panel

        console.print(
            Panel(
                f"[bold]Room link[/bold] (the host lets people in)\n{room_link}\n\n"
                f"[bold]Host link[/bold]\n{plural_host.host_link}",
                title=f"room {plural_host.room}",
            )
        )
    else:
        print(plain_links(plural_host.room, room_link, plural_host.host_link), flush=True)
    from plural.storage.running import announce, readdress, withdraw

    reporting = asyncio.create_task(shown.run()) if shown is not None else None

    announced = announce(
        settings.state_dir,
        room=plural_host.room,
        host_link=plural_host.host_link,
        guest_link=room_link,
        local_link=plural_host.local_link,
        workspace=settings.workspace,
    )

    def moved() -> None:
        readdress(
            announced,
            host_link=plural_host.host_link,
            guest_link=plural_host.room_link.link,
            local_link=plural_host.local_link,
        )
        if machine:
            # The daemon that started this host keeps the links too (`daemon/rooms.py`).
            _write_reply(
                {
                    "type": "links",
                    "host_link": plural_host.host_link,
                    "guest_link": plural_host.room_link.link,
                    "local_link": plural_host.local_link,
                }
            )

    plural_host.moved = moved
    try:
        if machine:
            await _serve_until_stdin_closes(plural_host, settings)
        else:
            await plural_host.serve()
    finally:
        withdraw(announced)
        if reporting is not None:
            reporting.cancel()
            with suppress(asyncio.CancelledError):
                await reporting
        await plural_host.close()
        # Last, so a hub that is slow to answer never delays closing the room itself.
        if shown is not None:
            await shown.offline()


async def _serve_until_stdin_closes(plural_host: "Host", settings: HostSettings) -> None:
    serving = asyncio.create_task(plural_host.serve())
    watching = asyncio.create_task(_control_until_stdin_closes(plural_host, settings))
    done, pending = await asyncio.wait({serving, watching}, return_when=asyncio.FIRST_COMPLETED)
    for task in pending:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task
    if serving in done:
        serving.result()


def _write_reply(message: dict[str, object]) -> None:
    print(json.dumps(message), flush=True)


async def _control_until_stdin_closes(plural_host: "Host", settings: HostSettings) -> None:
    from plural.host.control import MAX_LINE_BYTES, Control, read_lines, stream_of

    reader = await stream_of(sys.stdin.buffer, limit=2 * MAX_LINE_BYTES)
    control = Control(plural_host, settings, _write_reply)
    await read_lines(reader, control.handle)


@app.command()
def relay(
    bind: Annotated[str, typer.Option(help="Bind address.", envvar="PLURAL_RELAY_BIND")] = (
        "127.0.0.1"
    ),
    port: Annotated[int, typer.Option(help="Port.", envvar="PORT")] = 8787,
    proxy_hops: Annotated[
        int,
        typer.Option(
            min=0,
            help="Proxies in front of the relay, to tell guests apart. 0 when it is exposed.",
            envvar="PLURAL_RELAY_PROXY_HOPS",
        ),
    ] = 0,
    max_rooms: Annotated[
        int, typer.Option(min=1, help="Rooms at once.", envvar="PLURAL_RELAY_MAX_ROOMS")
    ] = DEFAULT_LIMITS.max_rooms,
    rooms_per_peer: Annotated[
        int,
        typer.Option(
            min=1,
            help="Rooms one address may host without an account.",
            envvar="PLURAL_RELAY_ROOMS_PER_PEER",
        ),
    ] = DEFAULT_LIMITS.max_rooms_per_peer,
    guests_per_peer: Annotated[
        int,
        typer.Option(
            min=1, help="Guests one address may bring.", envvar="PLURAL_RELAY_GUESTS_PER_PEER"
        ),
    ] = DEFAULT_LIMITS.max_guests_per_peer,
    clients_only: Annotated[
        bool,
        typer.Option(
            "--clients-only",
            help="Refuse anything that does not call itself a Plural client (or a --web-origin).",
            envvar="PLURAL_RELAY_CLIENTS_ONLY",
        ),
    ] = False,
    web_origins: Annotated[
        str,
        typer.Option(
            "--web-origin",
            help="Comma-separated origins of web clients let in by --clients-only.",
            envvar="PLURAL_RELAY_WEB_ORIGINS",
        ),
    ] = "",
    accounts_url: Annotated[
        str,
        typer.Option(
            "--accounts-url",
            help="Accounts service whose certificates hosts may open rooms with. The relay "
            "logs what it finds and, unless --require-account is set, refuses no one.",
            envvar="PLURAL_RELAY_ACCOUNTS_URL",
        ),
    ] = "",
    require_account: Annotated[
        bool,
        typer.Option(
            "--require-account",
            help="Refuse to open a room for a host without a valid "
            "certificate from --accounts-url. Guests are never asked for one.",
            envvar="PLURAL_RELAY_REQUIRE_ACCOUNT",
        ),
    ] = False,
    journal: Annotated[
        Path | None,
        typer.Option(
            help="SQLite file for a journal of who connected and when, as hashes. Without it "
            "the relay keeps none. Read it with `plural relay-report`.",
            envvar="PLURAL_RELAY_JOURNAL",
        ),
    ] = None,
    room_keys: Annotated[
        Path | None,
        typer.Option(
            help="SQLite file of which key and account hold each room, so a signed-in host keeps "
            "its room while it is away and across restarts. Without it this lasts while the "
            "relay runs.",
            envvar="PLURAL_RELAY_ROOM_KEYS",
        ),
    ] = None,
    rooms_per_account: Annotated[
        int,
        typer.Option(
            min=1,
            help="Rooms one signed-in account may host.",
            envvar="PLURAL_RELAY_ROOMS_PER_ACCOUNT",
        ),
    ] = DEFAULT_LIMITS.max_rooms_per_account,
) -> None:
    import uvicorn

    from plural.relay.app import create_app
    from plural.relay.open_files import allow_many_sockets

    if require_account and not accounts_url.strip():
        raise typer.BadParameter(
            "--require-account needs --accounts-url", param_hint="--require-account"
        )
    allow_many_sockets()
    limits = RelayLimits(
        max_rooms=max_rooms,
        max_rooms_per_peer=rooms_per_peer,
        max_rooms_per_account=rooms_per_account,
        max_guests_per_peer=guests_per_peer,
    )
    uvicorn.run(
        create_app(
            limits,
            proxy_hops=proxy_hops,
            clients_only=clients_only,
            web_origins=[item.strip() for item in web_origins.split(",") if item.strip()],
            accounts_url=accounts_url.strip() or None,
            require_account=require_account,
            journal=journal,
            room_keys=room_keys,
        ),
        host=bind,
        port=port,
        log_level="info",
        # A preview's address holds the secret of one person's link. The journal says who came.
        access_log=False,
        ws_max_size=4 * 1024 * 1024,
        proxy_headers=False,
    )


@app.command()
def daemon(
    port: Annotated[
        int, typer.Option(min=1, max=65535, help="Loopback port.", envvar="PLURAL_DAEMON_PORT")
    ] = 47831,
    origins: Annotated[
        str,
        typer.Option(
            "--origin",
            help="Comma-separated web client origins that may use the daemon.",
            envvar="PLURAL_DAEMON_ORIGINS",
        ),
    ] = "https://plrl.host,https://www.plrl.host",
    socket_file: Annotated[
        Path | None,
        typer.Option(
            "--socket",
            help="The socket for apps on this computer. Default: in the data directory.",
            envvar="PLURAL_DAEMON_SOCKET",
        ),
    ] = None,
) -> None:
    """Let the web client and the apps on this computer start rooms, in folders you choose."""
    from plural.daemon.app import create_app
    from plural.daemon.local import socket_path, supported
    from plural.daemon.serve import DaemonServer
    from plural.host.account import AccountError, AccountStore
    from plural.security.accounts_key import AccountsKey

    settings = HostSettings()
    store = AccountStore(settings.state_dir)
    try:
        linked = store.load()
    except AccountError as error:
        console.print(f"[red]{error}[/red]")
        raise typer.Exit(1) from error
    from plural.daemon.lock import DaemonLock
    from plural.daemon.port import PortState, port_state

    # One daemon per data directory, whatever port it was given: a program that does not find the
    # daemon it expected must not start another beside it.
    lock = DaemonLock.take(settings.state_dir)
    if lock is None:
        who = DaemonLock.holder(settings.state_dir)
        console.print(
            "Plural daemon is already running"
            + (f" (process {who})" if who is not None else "")
            + ". Nothing to do."
        )
        return
    taken = port_state(port)
    if taken is PortState.DAEMON:
        console.print(
            f"Plural daemon is already running on http://127.0.0.1:{port}. Nothing to do."
        )
        return
    if taken is PortState.BUSY:
        console.print(
            f"[red]Port {port} is used by something else.[/red] "
            "Stop it, or pick another port with `plural daemon --port`."
        )
        raise typer.Exit(1)
    server = DaemonServer(
        create_app(
            store,
            AccountsKey(linked.accounts if linked else DEFAULT_ACCOUNTS_URL),
            port=port,
            origins=tuple(item.strip() for item in origins.split(",") if item.strip()),
        ),
        port=port,
        socket_path=socket_file or (socket_path(settings.state_dir) if supported() else None),
    )
    server.open_socket()
    whose = (
        linked.email
        if linked
        else "this computer, which is not linked to an account (run `plural login` for the web)"
    )
    console.print(f"Plural daemon for {whose} on http://127.0.0.1:{port}.")
    if server.socket_path is not None and server.local_error is None:
        console.print(f"Apps on this computer: {server.socket_path}")
    if server.local_error is not None:
        console.print(f"[yellow]No socket for apps on this computer: {server.local_error}[/yellow]")
    console.print("Ctrl+C stops it.")
    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(server.serve())


@app.command()
def sessions(
    workspace: Annotated[
        Path | None, typer.Option(help="Only sessions that worked in this folder.")
    ] = None,
    limit: Annotated[int, typer.Option(min=1, help="How many to show.")] = 50,
    as_json: Annotated[bool, typer.Option("--json", help="One JSON array, for scripts.")] = False,
) -> None:
    found = list_sessions(HostSettings().state_dir, workspace=workspace)[:limit]
    if as_json:
        print(json.dumps([json.loads(info.model_dump_json()) for info in found]), flush=True)
        return
    if not found:
        console.print("No sessions yet.")
        return
    for info in found:
        console.print(
            f"[bold]{escape(info.title)}[/bold]  "
            f"[dim]{info.prompts} prompts · {ago(info.updated_at)}[/dim]",
            soft_wrap=True,
        )
        console.print(f"  [dim]{info.room}  {escape(info.workspace or '')}[/dim]", soft_wrap=True)


@app.command()
def rm(
    room: Annotated[str, typer.Argument(help="Session id.")],
    yes: Annotated[bool, typer.Option("--yes", "-y", help="Do not ask.")] = False,
) -> None:
    data_dir = HostSettings().state_dir
    try:
        info = read_session(session_path(data_dir, room))
    except ValueError as error:
        console.print(f"[red]{error}[/red]")
        raise typer.Exit(2) from error
    if info is None:
        console.print(f"[red]There is no session {room}.[/red]")
        raise typer.Exit(1)
    if not yes and not typer.confirm(f"Delete “{info.title}” ({room}) for good?"):
        raise typer.Exit(1)
    try:
        check_free(data_dir, room)
    except SessionBusy as error:
        console.print(f"[red]{room} is running on this computer: stop its host first.[/red]")
        raise typer.Exit(1) from error
    from plural.daemon import worktrees

    worktree = worktrees.of(data_dir, info.workspace)
    channel = hub_channel(data_dir, room)
    if channel is not None:
        from plural.host.account import AccountStore
        from plural.host.hub import HubClient, HubRefused, HubUnreachable, unlist_room

        # Deleted for everyone: the channel stops showing it first, or it is kept to try again.
        try:
            asyncio.run(unlist_room(HubClient(AccountStore(data_dir)), channel, room))
        except (HubRefused, HubUnreachable) as error:
            console.print(f"[red]Your team still sees {room}, so it was kept: {error}[/red]")
            raise typer.Exit(1) from error
    try:
        delete_session(data_dir, room)
    except SessionBusy as error:
        console.print(f"[red]{room} is running on this computer: stop its host first.[/red]")
        raise typer.Exit(1) from error
    if worktree is not None:
        asyncio.run(worktrees.retire(data_dir, worktree))
    console.print(f"Deleted {room}.")


@app.command()
def fork(
    room: Annotated[str, typer.Argument(help="Session id to copy.")],
    title: Annotated[str | None, typer.Option(help="Name of the new session.")] = None,
    before: Annotated[
        str | None, typer.Option(help="Copy only what came before this prompt id.")
    ] = None,
) -> None:
    """Copy a session into a new one, to try another way from the same point."""
    from datetime import UTC, datetime

    from plural.host.system import UlidGenerator
    from plural.storage.sessions import fork_session, prompt_seq

    data_dir = HostSettings().state_dir
    try:
        before_seq = None if before is None else prompt_seq(data_dir, room, before)
        if before is not None and before_seq is None:
            raise ValueError(f"there is no prompt {before} in {room}")
        new_room = UlidGenerator().new("r_")
        fork_session(
            data_dir,
            room,
            new_room,
            before_seq=before_seq,
            before_prompt_id=before,
            title=title,
            now=datetime.now(UTC),
        )
    except (ValueError, OSError, sqlite3.Error) as error:
        console.print(f"[red]{escape(str(error))}[/red]")
        raise typer.Exit(1) from error
    console.print(f"Forked {room} into {new_room}. Continue it with: plural -r {new_room}")


plugins_app = typer.Typer(help="Install and list the host's plugins.", no_args_is_help=True)
app.add_typer(plugins_app, name="plugins")


@plugins_app.command("install")
def plugins_install(
    source: Annotated[str, typer.Argument(help="A git URL, a plugin folder or a .py file.")],
    name: Annotated[str | None, typer.Option(help="Install under this name.")] = None,
) -> None:
    """Install a plugin. It runs inside the host with your permissions: install only code you
    trust. A running host picks it up with /plugins reload."""
    from plural.host.plugin_install import install
    from plural.host.plugins import PluginError

    try:
        target = install(source, HostSettings().state_dir / "plugins", name=name)
    except PluginError as error:
        console.print(f"[red]{escape(str(error))}[/red]")
        raise typer.Exit(1) from error
    console.print(f"Installed {escape(str(target))}. In a running session: /plugins reload")


@app.command()
def doctor(
    workspace: Annotated[Path, typer.Option(help="Project directory to check.")] = Path("."),
) -> None:
    settings = HostSettings(workspace=workspace)
    provider_ok, provider_detail = _provider_check(settings)
    checks = [
        ("python >= 3.12", sys.version_info >= (3, 12), sys.version.split()[0]),
        ("workspace exists", settings.workspace.is_dir(), str(settings.workspace.resolve())),
        ("data dir", _writable(settings.state_dir), str(settings.state_dir)),
        ("provider", provider_ok, provider_detail),
    ]
    from rich.table import Table

    table = Table("check", "status", "detail")
    for title, ok, detail in checks:
        table.add_row(title, "[green]ok[/green]" if ok else "[red]fail[/red]", detail)
    # plural-host is the name before 0.4.10: a copy left on the PATH is worth a note.
    for program in ("plural", "plural-host"):
        # Not a failure: an older copy that comes first runs instead of the one just installed.
        found = copies_of(program)
        if len(found) > 1:
            table.add_row(
                f"copies of {program}",
                "[yellow]note[/yellow]",
                escape("; ".join(str(copy) for copy in found) + " (the first one runs)"),
            )
    console.print(table)
    if not all(ok for _, ok, _ in checks):
        raise typer.Exit(1)


@app.command()
def export(
    room: Annotated[str, typer.Argument(help="Room id to export.")],
    out: Annotated[Path, typer.Option(help="Destination JSONL file.")] = Path("session.jsonl"),
) -> None:
    async def run() -> int:
        from plural.storage.jsonl_export import export_jsonl
        from plural.storage.sqlite_store import SqliteEventStore

        store = await SqliteEventStore.open(HostSettings().state_dir / "sessions" / f"{room}.db")
        try:
            return await export_jsonl(store, out)
        finally:
            await store.close()

    console.print(f"exported {asyncio.run(run())} events to {out}")


def _provider_check(settings: HostSettings) -> tuple[bool, str]:
    from plural.host.providers import ConfigError, build_provider, resolve_api_key

    try:
        build_provider(settings, resolve_api_key(settings, os.environ))
    except ConfigError as error:
        return False, str(error)
    return True, settings.agent_label()


def _writable(path: Path) -> bool:
    try:
        path.mkdir(parents=True, exist_ok=True)
    except OSError:
        return False
    probe = path / ".doctor"
    try:
        probe.write_text("ok")
        probe.unlink()
    except OSError:
        return False
    return True


def configure_logging(path: Path | None) -> None:
    import structlog

    processors: list[Any] = [
        structlog.contextvars.merge_contextvars,
        structlog.processors.add_log_level,
        structlog.processors.TimeStamper(fmt="iso"),
        structlog.processors.format_exc_info,
        structlog.processors.JSONRenderer(),
    ]
    if path is None:
        structlog.configure(
            processors=processors, logger_factory=structlog.PrintLoggerFactory(sys.stderr)
        )
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    structlog.configure(
        processors=processors,
        logger_factory=structlog.WriteLoggerFactory(file=path.open("a", encoding="utf-8")),
    )
