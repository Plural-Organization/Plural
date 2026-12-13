"""`plural remote`: remote access from a terminal, for a computer without a screen or a browser that
cannot reach the daemon (ADR 0020). Whoever runs these already acts as this computer's user."""

import time
from pathlib import Path
from typing import Annotated

import typer
from rich.console import Console
from rich.markup import escape

from plural.daemon.port import PortState, port_state
from plural.daemon.remote.store import Decision, RemoteStore, RemoteStoreError
from plural.host.account import AccountStore
from plural.host.config import DEFAULT_RELAY_URL, HostSettings
from plural.protocol.remote import machine_id, pairing_fragment

remote_app = typer.Typer(name="remote", no_args_is_help=True, add_completion=False)
console = Console()
WEB_APP = "https://plrl.host/app"
POLL_S = 0.5


def _store() -> RemoteStore:
    return RemoteStore(HostSettings().state_dir)


def _fail(message: str) -> typer.Exit:
    console.print(f"[red]{escape(message)}[/red]")
    return typer.Exit(1)


@remote_app.command()
def status() -> None:
    """Whether remote access is on, and who may use it."""
    try:
        state = _store().load()
    except RemoteStoreError as error:
        raise _fail(str(error)) from error
    console.print(f"remote access: {'on' if state.enabled else 'off'}")
    for project in state.projects:
        console.print(f"project  {escape(project.id)}  {escape(project.path)}")
    for device in state.devices:
        console.print(f"device   {device.key[:8]}  {escape(device.name)}")


@remote_app.command()
def on() -> None:
    """Let paired devices of your account control this computer."""
    _store().set_enabled(True)
    console.print("Remote access is on. It works while the daemon runs and the computer is awake.")


@remote_app.command()
def off() -> None:
    """Close the way in. Paired devices stay paired for the next time."""
    _store().set_enabled(False)
    console.print("Remote access is off.")


@remote_app.command()
def allow(folder: Annotated[Path, typer.Argument()] = Path()) -> None:
    """Share a project folder with your paired devices."""
    try:
        project = _store().allow(folder)
    except RemoteStoreError as error:
        raise _fail(str(error)) from error
    console.print(f"Shared {escape(project.path)}")


@remote_app.command()
def forget(project: str) -> None:
    """Stop sharing a project, by its folder or id."""
    if not _store().forget(project):
        raise _fail("no such project")
    console.print("No longer shared.")


@remote_app.command()
def revoke(device: str) -> None:
    """Remove a paired device, by its name or key."""
    store = _store()
    try:
        keys = [d.key for d in store.load().devices if d.key.startswith(device)]
        gone = store.revoke(keys[0] if len(keys) == 1 else device)
    except RemoteStoreError as error:
        raise _fail(str(error)) from error
    if gone is None:
        raise _fail("no such device")
    console.print(
        f"Revoked {escape(gone.name)}. Rooms it opened through the daemon stop; "
        "restart a room you started in a terminal if the device had opened it."
    )


@remote_app.command()
def pair(
    web: Annotated[str, typer.Option(help="The web app the other device opens.")] = WEB_APP,
    port: Annotated[int, typer.Option(envvar="PLURAL_DAEMON_PORT", hidden=True)] = 47831,
) -> None:
    """Pair a device: print a one-time link, then allow the device that opens it."""
    settings = HostSettings()
    store = RemoteStore(settings.state_dir)
    account = AccountStore(settings.state_dir)
    if account.load() is None:
        raise _fail("this computer is not linked to an account: run `plural login`")
    if not store.load().enabled:
        raise _fail("remote access is off: run `plural remote on`")
    if port_state(port) is not PortState.DAEMON:
        raise _fail("the daemon is not running: run `plural daemon`")
    from plural.daemon.remote.link import computer_name

    key = account.signer().verifier.public_b64()
    offer = store.open_offer("terminal")
    fragment = pairing_fragment(
        machine=machine_id(key),
        key=key,
        secret=offer.secret,
        relay=HostSettings().relay_url or DEFAULT_RELAY_URL,
        name=computer_name(),
    )
    console.print("Open this on the other device, within five minutes. Send it only to yourself:")
    print(f"{web}{fragment}", flush=True)
    try:
        while (pending := store.pending()) is None:
            if store.offer() is None:
                # The daemon spends the offer just before it writes the request.
                time.sleep(POLL_S)
                if (pending := store.pending()) is None:
                    raise _fail("the link expired or was used")
                break
            time.sleep(POLL_S)
        allowed = typer.confirm(
            f'Give "{pending.name}" ({pending.key[:8]}) host rights on this computer? '
            "It will be you in every session here and can control Plural."
        )
        store.decide(Decision(key=pending.key, allow=allowed))
    except KeyboardInterrupt:
        store.close_pairing()
        raise
    console.print("Paired." if allowed else "Refused.")
