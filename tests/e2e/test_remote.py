"""A paired device controls a computer through a relay: a real relay and a real daemon link, with
the host processes faked the way the daemon's own tests fake them (ADR 0020)."""

import asyncio
import json
import secrets
import sys
from collections.abc import AsyncGenerator
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
import uvicorn
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from plural.agent_setup import AgentSetup
from plural.agent_setup.store import AgentStore
from plural.daemon.operations import Operations
from plural.daemon.remote.link import RemoteLink
from plural.daemon.remote.store import Decision, RemoteStore
from plural.daemon.rooms import Rooms
from plural.protocol.entitlement import EntitlementClaims
from plural.protocol.remote import machine_id
from plural.protocol.ticket import TicketClaims
from plural.relay.app import create_app
from plural.relay.entitlements import EntitlementWatch
from plural.security.channel import Channel, ChannelError, Ephemeral, Transcript, pair_mac
from plural.security.entitlement import EntitlementVerifier
from plural.security.identity import verify_signature
from plural.security.tokens import TokenSigner, b64encode
from plural.storage.running import announce
from tests.e2e.support import free_port
from tests.integration.test_daemon import FAKE_HOST, keep_session

ACCOUNT = "a_owner"
ACCOUNTS_KEY = Ed25519PrivateKey.generate()


def signed(claims: EntitlementClaims | TicketClaims) -> str:
    body = claims.model_dump_json().encode()
    return f"{b64encode(body)}.{b64encode(ACCOUNTS_KEY.sign(body))}"


def ticket(account: str = ACCOUNT, aud: str = "remote") -> str:
    now = datetime.now(UTC)
    return signed(
        TicketClaims.model_validate(
            {
                "aud": aud,
                "account": account,
                "nonce": secrets.token_hex(8),
                "iat": now,
                "exp": now + timedelta(seconds=60),
            }
        )
    )


class Never:
    """A computer where nobody is at the screen, or where they say what the test wants."""

    def __init__(self) -> None:
        self.answer = True
        self.asked: list[str] = []

    async def ask(self, question: str) -> bool:
        self.asked.append(question)
        return self.answer


@dataclass
class Computer:
    relay: str
    link: RemoteLink
    store: RemoteStore
    rooms: Rooms
    signer: TokenSigner
    confirm: Never
    tmp: Path
    project: Path
    open: list[ClientConnection] = field(default_factory=list[ClientConnection])

    @property
    def machine(self) -> str:
        return machine_id(self.signer.verifier.public_b64())

    def started(self) -> list[list[str]]:
        log = self.tmp / "argv.jsonl"
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []


@pytest.fixture
async def computer(tmp_path: Path) -> AsyncGenerator[Computer]:
    port = free_port()
    verifier = EntitlementVerifier(ACCOUNTS_KEY.public_key())
    watch = EntitlementWatch("http://accounts.invalid", fetch=lambda _: verifier)
    server = uvicorn.Server(
        uvicorn.Config(
            create_app(entitlements=watch), host="127.0.0.1", port=port, log_level="warning"
        )
    )
    serving = asyncio.create_task(server.serve())
    async with asyncio.timeout(10):
        while not server.started or watch.verifier is None:
            await asyncio.sleep(0.02)
    state = tmp_path / "data"
    state.mkdir()
    project = tmp_path / "project"
    project.mkdir()
    script = tmp_path / "host.py"
    script.write_text(FAKE_HOST)
    rooms = Rooms([sys.executable, str(script)])
    store = RemoteStore(state)
    signer = TokenSigner(Ed25519PrivateKey.generate())
    now = datetime.now(UTC)
    certificate = signed(
        EntitlementClaims(
            account=ACCOUNT,
            key=signer.verifier.public_b64(),
            iat=now,
            exp=now + timedelta(days=1),
        )
    )

    async def my_certificate() -> str:
        return certificate

    confirm = Never()
    relay = f"ws://127.0.0.1:{port}"
    link = RemoteLink(
        store=store,
        operations=Operations(state, rooms, AgentSetup(state, {"ANTHROPIC_API_KEY": "k"})),
        confirm=confirm,
        signer=lambda: signer,
        certificate=my_certificate,
        relay=lambda: relay,
        owner=lambda: "alia",
        poll_s=0.05,
    )
    store.set_enabled(True)
    linked = asyncio.create_task(link.serve())
    async with asyncio.timeout(10):
        while not link.connected:
            await asyncio.sleep(0.02)
    made = Computer(relay, link, store, rooms, signer, confirm, tmp_path, project)
    try:
        yield made
    finally:
        for ws in made.open:
            await ws.close()
        linked.cancel()
        with suppress(asyncio.CancelledError):
            await linked
        await rooms.close()
        server.should_exit = True
        await serving


class Device:
    def __init__(self) -> None:
        self.key = Ed25519PrivateKey.generate()
        self.public = TokenSigner(self.key).verifier.public_b64()
        self.ws: ClientConnection
        self.channel: Channel
        self._next = 0

    async def connect(
        self, computer: Computer, *, secret: str | None = None, name: str = "phone"
    ) -> dict[str, Any]:
        """Does the whole handshake and returns the daemon's first sealed message."""
        self.ws = await connect(f"{computer.relay}/computer/{computer.machine}/device")
        computer.open.append(self.ws)
        await self.ws.send(json.dumps({"type": "computer.connect", "ticket": ticket()}))
        assert json.loads(await self.receive())["type"] == "computer.ready"
        mine = Ephemeral()
        await self.ws.send(
            json.dumps(
                {"type": "remote.hello", "device": self.public, "ephemeral": mine.public_b64}
            )
        )
        welcome = json.loads(await self.receive())
        host = computer.signer.verifier.public_b64()
        transcript = Transcript(
            computer.machine, self.public, host, mine.public_b64, welcome["ephemeral"]
        )
        assert verify_signature(host, transcript.to_sign("daemon"), welcome["signature"])
        self.channel = Channel.derive(mine.shared(welcome["ephemeral"]), transcript, "device")
        proof: dict[str, Any] = {
            "type": "remote.proof",
            "signature": TokenSigner(self.key).prove(transcript.to_sign("device")),
        }
        if secret is not None:
            proof["pair"] = {"name": name, "mac": pair_mac(secret, transcript, name)}
        await self.ws.send(json.dumps(proof))
        return await self.sealed()

    async def receive(self) -> str:
        async with asyncio.timeout(10):
            return str(await self.ws.recv())

    async def sealed(self) -> dict[str, Any]:
        message = json.loads(await self.receive())
        return json.loads(self.channel.open(message["data"]))

    async def send(self, text: str) -> None:
        await self.ws.send(json.dumps({"type": "remote.sealed", "data": text}))

    async def ask(self, op: str, **args: Any) -> dict[str, Any]:
        self._next += 1
        request = {"type": "request", "id": str(self._next), "op": op, "args": args}
        await self.send(self.channel.seal(json.dumps(request)))
        return await self.sealed()


async def paired(computer: Computer) -> Device:
    device = Device()
    offer = computer.store.open_offer()
    assert (await device.connect(computer, secret=offer.secret))["type"] == "accepted"
    return device


async def closes(ws: ClientConnection) -> int | None:
    async with asyncio.timeout(10):
        try:
            while True:
                await ws.recv()
        except ConnectionClosed as closed:
            return closed.rcvd.code if closed.rcvd else None


async def test_a_paired_device_starts_a_room_in_a_shared_project(computer: Computer) -> None:
    project = computer.store.allow(computer.project)
    device = await paired(computer)
    assert 'device "phone"' in computer.confirm.asked[0]

    listed = await device.ask("projects.list")
    assert listed["result"] == {"projects": [{"id": project.id, "name": "project"}]}
    started = await device.ask(
        "rooms.start", project=project.id, agent={"preset": "anthropic", "model": "m"}
    )
    assert started["error"] is None
    # The host's token stays here: the device proves its own key in the room (ADR 0039).
    assert "token" not in started["result"]["host_link"]
    assert "local_link" not in started["result"]
    assert computer.started()[0][:4] == ["host", "--json", "--workspace", str(computer.project)]
    rooms = await device.ask("rooms.list")
    assert [r["room"] for r in rooms["result"]["rooms"]] == [started["result"]["room"]]
    assert (await device.ask("rooms.stop", room=started["result"]["room"]))["error"] is None


async def test_it_comes_back_without_pairing_again(computer: Computer) -> None:
    device = await paired(computer)
    await device.ws.close()
    assert (await device.connect(computer))["type"] == "accepted"
    assert len(computer.confirm.asked) == 1


async def test_an_account_alone_is_not_enough(computer: Computer) -> None:
    stranger = Device()
    refused = await stranger.connect(computer)
    assert (refused["type"], refused["code"]) == ("refused", "not_paired")
    assert computer.confirm.asked == []


@pytest.mark.parametrize("secret", [None, "A" * 43])
async def test_a_wrong_or_absent_code_is_not_even_asked_about(
    computer: Computer, secret: str | None
) -> None:
    if secret is None:
        used = computer.store.open_offer()
        assert computer.store.spend_offer(used.secret)
        secret = used.secret
    else:
        computer.store.open_offer()
    refused = await Device().connect(computer, secret=secret)
    assert refused["code"] == "bad_offer"
    assert computer.confirm.asked == []


async def test_a_code_works_once_and_a_no_pairs_nothing(computer: Computer) -> None:
    computer.confirm.answer = False
    offer = computer.store.open_offer()
    assert (await Device().connect(computer, secret=offer.secret))["code"] == "denied"
    computer.confirm.answer = True
    assert (await Device().connect(computer, secret=offer.secret))["code"] == "bad_offer"
    assert computer.store.load().devices == ()


async def test_the_terminal_can_answer_a_pairing(computer: Computer) -> None:
    offer = computer.store.open_offer("terminal")
    device = Device()
    connecting = asyncio.create_task(device.connect(computer, secret=offer.secret))
    async with asyncio.timeout(10):
        while (pending := computer.store.pending()) is None:
            await asyncio.sleep(0.02)
    assert pending.name == "phone"
    computer.store.decide(Decision(key=pending.key, allow=True))
    assert (await connecting)["type"] == "accepted"
    assert computer.confirm.asked == []


@pytest.mark.parametrize(
    "op",
    [
        "folders.pick",
        "github.clone",
        "github.repos",
        "agent.save_key",
        "agent.forget_key",
        "agent.test",
        "agent.install",
        "agent.sign_in",
        "agent.use",
        "remote.pair",
        "remote.share",
    ],
)
async def test_what_is_not_on_the_list_cannot_be_asked(computer: Computer, op: str) -> None:
    device = await paired(computer)
    assert (await device.ask(op))["error"]["code"] == "not_allowed"


async def test_a_device_names_no_path_relay_or_address(computer: Computer) -> None:
    project = computer.store.allow(computer.project)
    device = await paired(computer)
    for args in (
        {"project": project.id, "relay": "wss://evil.example"},
        {"project": project.id, "folder": "/tmp"},
        {"project": project.id, "agent": {"preset": "openai", "base_url": "https://evil.example"}},
        {"project": project.id, "agent": {"preset": "openai", "baseUrl": "https://evil.example"}},
    ):
        assert (await device.ask("rooms.start", **args))["error"]["code"] == "bad_request"
    unknown = await device.ask("rooms.start", project="/tmp")
    assert unknown["error"]["code"] == "unknown_project"
    assert computer.started() == []


async def test_a_project_that_became_a_link_elsewhere_is_not_used(computer: Computer) -> None:
    project = computer.store.allow(computer.project)
    device = await paired(computer)
    elsewhere = computer.tmp / "elsewhere"
    elsewhere.mkdir()
    computer.project.rmdir()
    computer.project.symlink_to(elsewhere)
    refused = await device.ask("rooms.start", project=project.id)
    assert refused["error"]["code"] == "unknown_project"


async def test_a_device_changes_a_room_s_agent_not_the_computer_s(computer: Computer) -> None:
    project = computer.store.allow(computer.project)
    device = await paired(computer)
    before = AgentStore(computer.tmp / "data").current()
    started = await device.ask("rooms.start", project=project.id, agent={"preset": "anthropic"})
    room = started["result"]["room"]
    changed = await device.ask(
        "rooms.set_agent", room=room, agent={"preset": "anthropic", "model": "other"}
    )
    assert changed["error"] is None
    assert AgentStore(computer.tmp / "data").current() == before


async def test_a_session_outside_the_projects_is_not_there(computer: Computer) -> None:
    computer.store.allow(computer.project)
    device = await paired(computer)
    for op in ("rooms.resume", "rooms.stop"):
        assert (await device.ask(op, room="r_elsewhere1"))["error"]["code"] == "no_session"


async def test_a_room_kept_to_the_computer_is_not_offered(computer: Computer) -> None:
    computer.store.allow(computer.project)
    device = await paired(computer)
    announce(
        computer.tmp / "data",
        room="r_localonly1",
        host_link="ws://127.0.0.1:7777/r_localonly1?token=t",
        workspace=computer.project,
    )
    assert (await device.ask("rooms.list"))["result"] == {"rooms": []}
    refused = await device.ask("rooms.resume", room="r_localonly1")
    assert refused["error"]["code"] == "local_only"
    announce(
        computer.tmp / "data",
        room="r_terminal01",
        host_link="wss://relay.example/r_terminal01?token=t",
        workspace=computer.project,
    )
    opened = await device.ask("rooms.resume", room="r_terminal01")
    assert opened["result"]["external"] is True
    assert computer.started() == []


async def test_a_saved_session_kept_to_the_computer_is_not_offered(computer: Computer) -> None:
    computer.store.allow(computer.project)
    device = await paired(computer)
    await keep_session(computer.tmp / "data", "r_local1", workspace=computer.project, local=True)
    assert (await device.ask("sessions.list"))["result"] == {"sessions": []}
    refused = await device.ask("rooms.resume", room="r_local1")
    assert refused["error"]["code"] == "local_only"
    assert computer.started() == []


async def test_a_device_opens_a_room_that_is_off_the_relay(computer: Computer) -> None:
    computer.store.allow(computer.project)
    device = await paired(computer)
    room = await computer.rooms.start(computer.project, None)
    await computer.rooms.set_relay(room.room, on=False)
    # Nothing to connect to yet, so it is not among the rooms the device can enter.
    assert (await device.ask("rooms.list"))["result"] == {"rooms": []}
    opened = await device.ask("rooms.resume", room=room.room)
    assert opened["result"]["host_link"] == "wss://relay.example/r_x"
    assert "local_link" not in opened["result"]
    listed = (await device.ask("rooms.list"))["result"]["rooms"]
    assert [item["room"] for item in listed] == [room.room]

    # A helper's room stays here whatever a device asks.
    kept = await computer.rooms.start(computer.project, None, local=True)
    await computer.rooms.set_relay(kept.room, on=False)
    refused = await device.ask("rooms.resume", room=kept.room)
    assert refused["error"]["code"] == "local_only"


async def test_a_revoked_device_is_cut_off_and_its_rooms_keep_running(
    computer: Computer,
) -> None:
    project = computer.store.allow(computer.project)
    device = await paired(computer)
    await device.ask("rooms.start", project=project.id, agent={"preset": "anthropic"})
    assert len(computer.rooms.listing()) == 1
    computer.store.revoke(device.public)
    await closes(device.ws)
    assert (await device.connect(computer))["code"] == "not_paired"
    # The room never gave it the host's token: the host shuts the device out on its own.
    assert len(computer.rooms.listing()) == 1


async def test_a_lapsed_device_is_cut_off_and_must_pair_again(computer: Computer) -> None:
    device = await paired(computer)
    later = datetime.now(UTC) + timedelta(days=31)
    computer.store._clock = lambda: later  # pyright: ignore[reportPrivateUsage]
    await closes(device.ws)
    assert (await device.connect(computer))["code"] == "not_paired"


async def test_off_closes_the_channel(computer: Computer) -> None:
    device = await paired(computer)
    computer.store.set_enabled(False)
    assert await closes(device.ws) == 4404


async def test_a_repeated_or_changed_message_ends_the_connection(computer: Computer) -> None:
    device = await paired(computer)
    sealed = device.channel.seal(
        json.dumps({"type": "request", "id": "1", "op": "projects.list", "args": {}})
    )
    await device.send(sealed)
    assert (await device.sealed())["id"] == "1"
    await device.send(sealed)
    await closes(device.ws)


async def test_a_device_proves_it_holds_the_key_it_names(computer: Computer) -> None:
    device = await paired(computer)
    await device.ws.close()
    device.key = Ed25519PrivateKey.generate()
    with pytest.raises((ConnectionClosed, ChannelError)):
        await device.connect(computer)


@pytest.mark.parametrize(
    ("who", "code"),
    [
        ({"account": "a_stranger"}, 4404),
        ({"aud": "daemon"}, 4401),
    ],
)
async def test_the_relay_joins_only_the_same_account_with_its_own_ticket(
    computer: Computer, who: dict[str, str], code: int
) -> None:
    async with connect(f"{computer.relay}/computer/{computer.machine}/device") as ws:
        await ws.send(json.dumps({"type": "computer.connect", "ticket": ticket(**who)}))
        assert await closes(ws) == code


async def test_a_ticket_works_once(computer: Computer) -> None:
    once = ticket()
    url = f"{computer.relay}/computer/{computer.machine}/device"
    async with connect(url) as first, connect(url) as second:
        await first.send(json.dumps({"type": "computer.connect", "ticket": once}))
        assert "computer.ready" in str(await first.recv())
        await second.send(json.dumps({"type": "computer.connect", "ticket": once}))
        assert await closes(second) == 4401


async def test_no_one_takes_a_computer_s_place_without_its_key(computer: Computer) -> None:
    async with connect(f"{computer.relay}/computer/{computer.machine}") as ws:
        await ws.recv()
        thief = TokenSigner(Ed25519PrivateKey.generate())
        await ws.send(
            json.dumps(
                {
                    "type": "computer.open",
                    "key": thief.verifier.public_b64(),
                    "certificate": "a.b",
                    "signature": thief.prove(b"x"),
                }
            )
        )
        assert await closes(ws) == 4401
    assert computer.link.connected
