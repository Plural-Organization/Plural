"""How soon a computer with remote control comes back to a relay that went away."""

import asyncio
from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager, suppress
from http import HTTPStatus
from itertools import pairwise
from pathlib import Path
from typing import cast

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from websockets.asyncio.server import ServerConnection, serve
from websockets.http11 import Request, Response

from plural.daemon.confirm import Confirm
from plural.daemon.operations import Operations
from plural.daemon.remote import link as remote_link
from plural.daemon.remote.link import RemoteLink
from plural.daemon.remote.store import RemoteStore
from plural.protocol.remote import ComputerChallenge, ComputerReady
from plural.security.tokens import TokenSigner


@asynccontextmanager
async def knocking(
    tmp_path: Path, answer: Callable[[int], HTTPStatus | None]
) -> AsyncGenerator[list[float]]:
    """A computer and a relay that answers try number n with a status, or lets it in and closes the
    way a relay that is being replaced does. Yields when each try came."""
    loop = asyncio.get_running_loop()
    tries: list[float] = []

    def refuse(connection: ServerConnection, _: Request) -> Response | None:
        tries.append(loop.time())
        status = answer(len(tries))
        return None if status is None else connection.respond(status, "")

    async def let_in(socket: ServerConnection) -> None:
        await socket.send(ComputerChallenge(nonce="n" * 32).model_dump_json())
        await socket.recv()
        await socket.send(ComputerReady().model_dump_json())
        await socket.close(1012)

    async def certificate() -> str:
        return "a certificate"

    signer = TokenSigner(Ed25519PrivateKey.generate())
    store = RemoteStore(tmp_path)
    store.set_enabled(True)
    async with serve(let_in, "127.0.0.1", 0, process_request=refuse) as relay:
        port = next(iter(relay.sockets)).getsockname()[1]
        link = RemoteLink(
            store=store,
            operations=cast(Operations, None),
            confirm=cast(Confirm, None),
            signer=lambda: signer,
            certificate=certificate,
            relay=lambda: f"ws://127.0.0.1:{port}",
            owner=lambda: "alia",
        )
        serving = asyncio.create_task(link.serve())
        try:
            yield tries
        finally:
            serving.cancel()
            with suppress(asyncio.CancelledError):
                await serving


async def came(tries: list[float], count: int, within: float) -> None:
    async with asyncio.timeout(within):
        while len(tries) < count:
            await asyncio.sleep(0.01)


@pytest.mark.parametrize("status", [HTTPStatus.BAD_GATEWAY, HTTPStatus.SERVICE_UNAVAILABLE])
async def test_a_proxy_without_its_relay_is_asked_again_soon(
    tmp_path: Path, status: HTTPStatus
) -> None:
    async with knocking(tmp_path, lambda n: status if n == 1 else None) as tries:
        await came(tries, 2, within=3)


async def test_a_relay_without_remote_control_is_not_asked_every_second(tmp_path: Path) -> None:
    async with knocking(tmp_path, lambda _: HTTPStatus.FORBIDDEN) as tries:
        await came(tries, 1, within=3)
        await asyncio.sleep(1.5)
        assert len(tries) == 1


async def test_after_a_good_stay_it_comes_back_at_once_every_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(remote_link, "STEADY_S", 0.0)
    async with knocking(tmp_path, lambda _: None) as tries:
        # Were the wait to double, the fifth try would come after 7.5 seconds.
        await came(tries, 5, within=5)


async def test_a_computer_pushed_out_at_once_waits_longer_each_time(tmp_path: Path) -> None:
    async with knocking(tmp_path, lambda _: None) as tries:
        await came(tries, 4, within=8)
    first, second, third = (after - before for before, after in pairwise(tries))
    assert first < second < third
