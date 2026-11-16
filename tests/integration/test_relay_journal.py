import asyncio
import json
import sqlite3
import urllib.request
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path

import uvicorn
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from tests.e2e.support import free_port
from websockets.asyncio.client import connect

from plural.protocol.relay import RelayOpen
from plural.relay.app import create_app
from plural.relay.journal import SqliteJournal
from plural.relay.report import read, summarize
from plural.security.tokens import TokenSigner


@asynccontextmanager
async def relay_with_journal(journal: Path | None) -> AsyncGenerator[str]:
    port = free_port()
    server = uvicorn.Server(
        uvicorn.Config(
            create_app(journal=journal), host="127.0.0.1", port=port, log_level="warning"
        )
    )
    task = asyncio.create_task(server.serve())
    async with asyncio.timeout(10):
        while not server.started:
            await asyncio.sleep(0.01)
    try:
        yield f"127.0.0.1:{port}"
    finally:
        server.should_exit = True
        await task


async def _visit(url: str, room: str, signer: TokenSigner, *, guests: int) -> None:
    async with connect(f"ws://{url}/host/{room}") as host:
        opening = RelayOpen(
            room=room, public_key=signer.verifier.public_b64(), proof=signer.prove(room.encode())
        )
        await host.send(opening.model_dump_json())
        await _opened(url)
        for _ in range(guests):
            async with connect(f"ws://{url}/{room}") as guest:
                await guest.send("hello")
                await host.recv()
            await host.recv()


async def _opened(url: str) -> None:
    def rooms() -> int:
        with urllib.request.urlopen(f"http://{url}/metrics", timeout=5) as response:
            return int(json.load(response)["rooms"])

    async with asyncio.timeout(5):
        while await asyncio.to_thread(rooms) != 1:
            await asyncio.sleep(0.02)


def _rows(path: Path) -> list[tuple[str, str, str, str]]:
    with sqlite3.connect(path) as db:
        return db.execute("SELECT kind, room, host, peer FROM events ORDER BY rowid").fetchall()


async def test_the_journal_says_who_came_and_went_without_naming_them(tmp_path: Path) -> None:
    path = tmp_path / "journal.db"
    signer = TokenSigner(Ed25519PrivateKey.generate())

    async with relay_with_journal(path) as url:
        await _visit(url, "r_secret_room", signer, guests=1)
        await asyncio.sleep(0.1)

    rows = _rows(path)
    assert [kind for kind, *_ in rows] == [
        "host_connected",
        "guest_joined",
        "guest_left",
        "host_left",
    ]
    assert len({(room, host) for _, room, host, _ in rows}) == 1
    stored = path.read_bytes()
    for named in ("r_secret_room", signer.verifier.public_b64(), "127.0.0.1"):
        assert named.encode() not in stored


async def test_the_same_host_is_the_same_value_after_the_relay_restarts(tmp_path: Path) -> None:
    path = tmp_path / "journal.db"
    signer = TokenSigner(Ed25519PrivateKey.generate())

    for room in ("r_one", "r_two"):
        async with relay_with_journal(path) as url:
            await _visit(url, room, signer, guests=0)
            await asyncio.sleep(0.1)

    rows = _rows(path)
    assert len({host for _, _, host, _ in rows}) == 1
    assert len({room for _, room, _, _ in rows}) == 2
    report = summarize(read(path), date(2099, 1, 1))
    assert [row.active_days for row in report.hosts] == [1]


async def test_a_full_queue_drops_a_line_and_does_not_wait(tmp_path: Path) -> None:
    journal = await SqliteJournal.open(tmp_path / "journal.db")
    try:
        # Nothing awaits in between, so the writer does not run and the queue fills.
        for _ in range(10_001):
            journal.record("host_connected", room="r", host="h", peer="p")
        assert journal.dropped == 1
    finally:
        await journal.close()

    assert len(_rows(tmp_path / "journal.db")) == 10_000
