"""How the daemon's listeners end."""

import asyncio
import time

import httpx2
import pytest
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route
from tests.e2e.support import free_port

from plural.daemon import serve
from plural.daemon.serve import DaemonServer


async def test_a_call_that_waits_for_news_does_not_hold_up_the_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(serve, "LAST_ANSWERS_S", 1)
    asked = asyncio.Event()

    async def news(_: Request) -> Response:
        asked.set()
        await asyncio.sleep(60)
        return Response()

    port = free_port()
    server = DaemonServer(Starlette(routes=[Route("/news", news)]), port=port)
    serving = asyncio.create_task(server.serve())
    async with asyncio.timeout(10):
        while not server.started:
            await asyncio.sleep(0.01)
        async with httpx2.AsyncClient(trust_env=False) as client:
            call = asyncio.create_task(client.get(f"http://127.0.0.1:{port}/news", timeout=60))
            await asked.wait()
            began = time.monotonic()
            server.stop()
            await serving
            assert time.monotonic() - began < 5
            await asyncio.gather(call, return_exceptions=True)
