"""A signed-in host's room stays its own while the host is away, and across relay restarts."""

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
import uvicorn
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_relay_limits import Clock, alive, closed_with
from tests.e2e.support import free_port
from tests.system_env import unix_only
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from plural.host.inbox import Inbox
from plural.host.transport.relay_link import ROOM_TAKEN_REASON, RelayLink
from plural.host.transport.sealing import HostSeal
from plural.protocol.capability import SuccessionClaims
from plural.protocol.entitlement import EntitlementClaims
from plural.protocol.relay import RelayOpen
from plural.relay.app import create_app
from plural.relay.entitlements import EntitlementWatch
from plural.relay.limits import RelayLimits
from plural.relay.room_keys import PRUNE_EVERY_S, RoomKeys
from plural.relay.rooms import CLOSE_HANDED_OVER, CLOSE_RATE_LIMITED, CLOSE_ROOM_TAKEN
from plural.security.entitlement import EntitlementVerifier
from plural.security.succession import STATEMENT_TTL, sign_succession
from plural.security.tokens import TokenSigner, b64encode

ACCOUNTS = Ed25519PrivateKey.generate()
TTL = RelayLimits(room_ttl_s=60).room_ttl_s


def certificate(account: str, host: TokenSigner) -> str:
    now = datetime.now(UTC)
    claims = EntitlementClaims(
        account=account, key=host.verifier.public_b64(), iat=now, exp=now + timedelta(days=14)
    )
    body = claims.model_dump_json().encode()
    return f"{b64encode(body)}.{b64encode(ACCOUNTS.sign(body))}"


@dataclass(slots=True)
class Relay:
    url: str
    clock: Clock

    async def host(
        self,
        room: str,
        signer: TokenSigner,
        account: str | None = None,
        succession: str | None = None,
    ) -> ClientConnection:
        socket = await connect(f"ws://{self.url}/host/{room}")
        opening = RelayOpen(
            room=room,
            public_key=signer.verifier.public_b64(),
            proof=signer.prove(room.encode()),
            entitlement=None if account is None else certificate(account, signer),
            succession=succession,
        )
        with suppress(ConnectionClosed):
            await socket.send(opening.model_dump_json())
        return socket


@asynccontextmanager
async def relay(
    room_keys: Path | None = None, limits: RelayLimits | None = None
) -> AsyncGenerator[Relay]:
    watch = EntitlementWatch(
        "https://accounts.example", fetch=lambda _: EntitlementVerifier(ACCOUNTS.public_key())
    )
    clock = Clock()
    port = free_port()
    server = uvicorn.Server(
        uvicorn.Config(
            create_app(
                limits or RelayLimits(room_ttl_s=60),
                clock=clock,
                entitlements=watch,
                room_keys=room_keys,
            ),
            host="127.0.0.1",
            port=port,
            log_level="warning",
        )
    )
    task = asyncio.create_task(server.serve())
    async with asyncio.timeout(10):
        while not server.started or not watch.ready:
            await asyncio.sleep(0.01)
    try:
        yield Relay(f"127.0.0.1:{port}", clock)
    finally:
        server.should_exit = True
        await task


async def leave(socket: ClientConnection) -> None:
    await socket.close()
    await asyncio.sleep(0.2)


async def test_a_signed_in_hosts_room_is_kept_past_the_ttl() -> None:
    owner = TokenSigner(Ed25519PrivateKey.generate())
    async with relay() as running:
        await leave(await running.host("r_a", owner, "a_owner"))
        running.clock.advance(TTL + 1)

        other_account = await running.host(
            "r_a", TokenSigner(Ed25519PrivateKey.generate()), "a_other"
        )
        assert await closed_with(other_account) == CLOSE_ROOM_TAKEN
        anonymous = await running.host("r_a", TokenSigner(Ed25519PrivateKey.generate()))
        assert await closed_with(anonymous) == CLOSE_ROOM_TAKEN

        back = await running.host("r_a", owner, "a_owner")
        assert await alive(back)


async def test_the_owner_comes_back_with_a_new_key() -> None:
    async with relay() as running:
        first = TokenSigner(Ed25519PrivateKey.generate())
        await leave(await running.host("r_a", first, "a_owner"))
        running.clock.advance(TTL + 1)
        reinstalled = await running.host(
            "r_a", TokenSigner(Ed25519PrivateKey.generate()), "a_owner"
        )
        assert await alive(reinstalled)
        # The room is the new key's now.
        assert await closed_with(await running.host("r_a", first)) == CLOSE_ROOM_TAKEN


async def test_a_room_handed_to_the_owners_other_computer_stays_there() -> None:
    old, new = (TokenSigner(Ed25519PrivateKey.generate()) for _ in range(2))
    now = datetime.now(UTC)
    word = sign_succession(
        old,
        SuccessionClaims(
            room="r_a",
            from_key=old.verifier.public_b64(),
            to_key=new.verifier.public_b64(),
            last_seq=7,
            iat=now,
            exp=now + STATEMENT_TTL,
        ),
    )
    async with relay() as running:
        before = await running.host("r_a", old, "a_owner")
        assert await alive(before)
        after = await running.host("r_a", new, "a_owner", succession=word)
        # The old host hears that it was succeeded, so it stops instead of coming back.
        assert await closed_with(before) == CLOSE_HANDED_OVER
        assert await closed_with(await running.host("r_a", old, "a_owner")) == CLOSE_ROOM_TAKEN
        assert await alive(after)


@unix_only
async def test_a_restart_does_not_free_a_signed_in_hosts_room(tmp_path: Path) -> None:
    held = tmp_path / "rooms.db"
    owner = TokenSigner(Ed25519PrivateKey.generate())
    async with relay(held) as running:
        await leave(await running.host("r_a", owner, "a_owner"))

    async with relay(held) as restarted:
        intruder = await restarted.host("r_a", TokenSigner(Ed25519PrivateKey.generate()))
        assert await closed_with(intruder) == CLOSE_ROOM_TAKEN
        assert await alive(await restarted.host("r_a", owner, "a_owner"))
    assert held.stat().st_mode & 0o777 == 0o600


@unix_only
async def test_a_relay_that_takes_over_knows_rooms_opened_after_it_started(tmp_path: Path) -> None:
    held = tmp_path / "rooms.db"
    owner = TokenSigner(Ed25519PrivateKey.generate())
    async with relay(held) as old, relay(held) as new:
        await leave(await old.host("r_a", owner, "a_owner"))

        intruder = await new.host("r_a", TokenSigner(Ed25519PrivateKey.generate()), "a_other")
        assert await closed_with(intruder) == CLOSE_ROOM_TAKEN
        assert await alive(await new.host("r_a", owner, "a_owner"))


@unix_only
async def test_a_host_that_comes_before_the_accounts_key_keeps_its_room(
    tmp_path: Path,
) -> None:
    held = tmp_path / "rooms.db"
    owner = TokenSigner(Ed25519PrivateKey.generate())
    async with relay(held) as running:
        await leave(await running.host("r_a", owner, "a_owner"))

    def away(_: str) -> EntitlementVerifier:
        raise OSError("the accounts service is away")

    watch = EntitlementWatch("https://accounts.example", fetch=away)
    port = free_port()
    app = create_app(entitlements=watch, room_keys=held)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning"))
    task = asyncio.create_task(server.serve())
    async with asyncio.timeout(5):
        while not server.started:
            await asyncio.sleep(0.01)
    assert not watch.ready
    await leave(await Relay(f"127.0.0.1:{port}", Clock()).host("r_a", owner, "a_owner"))
    server.should_exit = True
    await task

    async with relay(held) as later:
        intruder = await later.host("r_a", TokenSigner(Ed25519PrivateKey.generate()), "a_other")
        assert await closed_with(intruder) == CLOSE_ROOM_TAKEN


async def test_a_room_left_to_a_host_without_an_account_is_not_kept() -> None:
    signer = TokenSigner(Ed25519PrivateKey.generate())
    async with relay() as running:
        await leave(await running.host("r_a", signer, "a_owner"))
        # The same key, signed out: it keeps its room, but only as long as an anonymous one does.
        await leave(await running.host("r_a", signer))
        running.clock.advance(TTL + 1)
        newcomer = await running.host("r_a", TokenSigner(Ed25519PrivateKey.generate()))
        assert await alive(newcomer)


async def test_signed_in_hosts_are_counted_by_account_not_by_address() -> None:
    limits = RelayLimits(room_ttl_s=60, max_rooms_per_peer=1, max_rooms_per_account=2)
    async with relay(limits=limits) as running:
        signer = TokenSigner(Ed25519PrivateKey.generate())
        rooms = [await running.host(f"r_{index}", signer, "a_team") for index in range(2)]
        assert all([await alive(room) for room in rooms])
        third = await running.host("r_2", signer, "a_team")
        assert await closed_with(third) == CLOSE_RATE_LIMITED
        assert third.close_reason == (
            "your account shares 2 sessions, the most at once: close one to others first"
        )
        colleague = await running.host("r_3", TokenSigner(Ed25519PrivateKey.generate()), "a_mate")
        assert await alive(colleague), "the same address, another account"


@pytest.mark.parametrize(
    ("room", "reason"),
    [
        ("r_a", ROOM_TAKEN_REASON),
        ("r_b", "one address shares 1 sessions at once without an account: close one first"),
    ],
)
async def test_a_host_the_relay_does_not_take_says_why(room: str, reason: str) -> None:
    limits = RelayLimits(max_rooms_per_peer=2 if room == "r_a" else 1)
    async with relay(limits=limits) as running:
        holder = await running.host("r_a", TokenSigner(Ed25519PrivateKey.generate()))
        assert await alive(holder)
        seen: list[tuple[bool, str | None]] = []
        link = RelayLink(
            url=f"ws://{running.url}",
            seal=HostSeal(room=room, signer=TokenSigner(Ed25519PrivateKey.generate())),
            on_status=lambda connected, reason, _retry: seen.append((connected, reason)),
        )
        serving = asyncio.create_task(link.serve(Inbox()))
        try:
            async with asyncio.timeout(5):
                while not seen:
                    await asyncio.sleep(0.02)
        finally:
            serving.cancel()
            with suppress(asyncio.CancelledError):
                await serving
        assert seen[0] == (False, reason)


async def test_a_file_that_cannot_be_opened_leaves_the_relay_running(tmp_path: Path) -> None:
    blocked = tmp_path / "not-a-folder"
    blocked.write_text("")
    async with relay(blocked / "rooms.db") as running:
        assert await alive(await running.host("r_a", TokenSigner(Ed25519PrivateKey.generate())))


async def test_one_account_holds_a_bounded_number_of_rooms(tmp_path: Path) -> None:
    clock = Clock()
    keys = await RoomKeys.open(tmp_path / "rooms.db", clock=clock, max_per_account=3)
    try:
        for number in range(5):
            await keys.hold(f"r_{number}", "k", "a_one")
            clock.advance(1)
        await keys.hold("r_other", "k", "a_two")
        assert [keys.get(f"r_{number}") is None for number in range(5)] == [
            True,
            True,
            False,
            False,
            False,
        ]
        assert keys.get("r_other") is not None
    finally:
        await keys.close()
    again = await RoomKeys.open(tmp_path / "rooms.db", clock=clock)
    try:
        assert again.get("r_0") is None
        assert again.get("r_4") is not None
    finally:
        await again.close()


async def test_rooms_nobody_came_back_to_are_pruned_while_the_relay_runs(tmp_path: Path) -> None:
    clock = Clock()
    keys = await RoomKeys.open(tmp_path / "rooms.db", clock=clock, kept_s=100)
    try:
        await keys.hold("r_old", "k", "a_one")
        clock.advance(PRUNE_EVERY_S + 1)
        await keys.hold("r_new", "k", "a_two")
        assert "r_old" not in keys._held  # pyright: ignore[reportPrivateUsage]
        db = keys._db  # pyright: ignore[reportPrivateUsage]
        assert db is not None
        async with db.execute("SELECT room FROM rooms") as cursor:
            assert [row[0] for row in await cursor.fetchall()] == ["r_new"]
    finally:
        await keys.close()


async def test_a_room_that_moved_to_another_account_counts_only_there() -> None:
    clock = Clock()
    keys = RoomKeys(clock=clock, max_per_account=2)
    await keys.hold("r_moved", "k", "a_one")
    clock.advance(1)
    await keys.hold("r_moved", "k", "a_two")
    for number in range(2):
        clock.advance(1)
        await keys.hold(f"r_{number}", "k", "a_one")
    assert keys.get("r_moved") is not None
    assert keys.get("r_0") is not None
