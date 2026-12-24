"""A host and the hub (ADR 0023): a shared room is shown, a private one never leaves."""

import json
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from collections.abc import Generator
from contextlib import closing, contextmanager
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import uvicorn
from pydantic import BaseModel
from starlette.testclient import TestClient
from starlette.types import Message, Receive, Scope, Send
from tests.system_env import BARE_ENV

from plural.fake_hub import create_app
from plural.fake_hub.local import link_computer as sign_in
from plural.host.account import AccountStore
from plural.host.config import HostSettings
from plural.host.hub import HubPresence, HubRefused, HubUnreachable, open_hub_presence
from plural.protocol.events import PromptAccepted
from plural.protocol.hub import RoomVisibility, SharedRoomPublish, SharedRoomUpdate
from plural.protocol.models import (
    Delivery,
    Origin,
    Provenance,
    Role,
    SessionState,
)
from plural.security.identity import Identity, authorization
from plural.storage.sessions import fork_session, session_path
from plural.storage.sqlite_store import SqliteEventStore

ROOM = "r_01M8YEAQSYHQS4KYQ2K3GJBY5S"
RELAY = "ws://127.0.0.1:9"
OWNER = {"x-plural-fake-account": "a_dev", "idempotency-key": "setup-request"}


class Hub:
    """The fake hub on a real port, with the requests that reached it over the network.

    `ahead` is how far its clock is from this computer's: a computer whose own clock is wrong by
    as much the other way sees the same.
    """

    def __init__(self, relays: tuple[str, ...] = (), ahead: timedelta = timedelta(0)) -> None:
        self.ahead = ahead
        self.app = create_app(clock=self.now, relays=relays)
        self.seen: list[tuple[str, str]] = []
        self.url = ""
        self.direct = TestClient(self.app)
        org = self.direct.post("/v1/orgs", headers=OWNER, json={"name": "Acme"})
        self.org = org.json()["organization"]["id"]
        channel = self.direct.post(
            f"/v1/orgs/{self.org}/channels", headers=OWNER, json={"name": "general"}
        )
        self.channel: str = channel.json()["id"]

    def now(self) -> datetime:
        return datetime.now(UTC) + self.ahead

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            self.seen.append((scope["method"], scope["path"]))

        async def dated(message: Message) -> None:
            if message["type"] == "http.response.start":
                date = (b"date", format_datetime(self.now(), usegmt=True).encode())
                message = {**message, "headers": [*message["headers"], date]}
            await send(message)

        await self.app(scope, receive, dated)

    def rooms(self) -> list[dict[str, Any]]:
        reply = self.direct.get(f"/v1/channels/{self.channel}/rooms", headers=OWNER)
        return reply.json()["items"]


@contextmanager
def serving(relays: tuple[str, ...] = (RELAY,), ahead: timedelta = timedelta(0)) -> Generator[Hub]:
    hub = Hub(relays, ahead)
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    hub.url = f"http://127.0.0.1:{listener.getsockname()[1]}"
    config = uvicorn.Config(hub, log_level="warning", lifespan="off", date_header=False)
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    try:
        while not server.started:
            time.sleep(0.01)
        yield hub
    finally:
        server.should_exit = True
        thread.join(timeout=10)


def start_host(tmp_path: Path, *extra: str, **environment: str) -> subprocess.Popen[str]:
    project = tmp_path / "project"
    project.mkdir(exist_ok=True)
    command = [str(Path(sys.executable).parent / "plural"), "host", "--json"]
    # A relay nothing listens on: a test never reaches ours, and the fake hub knows this address.
    command += ["--workspace", str(project), "--port", "0", "--relay", RELAY, *extra]
    return subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env={
            "PLURAL_DATA_DIR": str(tmp_path / "data"),
            "PLURAL_MCP_URL": "",
            **BARE_ENV,
            **environment,
        },
        text=True,
    )


@contextmanager
def hosting(tmp_path: Path, *extra: str, **environment: str) -> Generator[dict[str, Any]]:
    child = start_host(tmp_path, *extra, **environment)
    assert child.stdout is not None
    assert child.stdin is not None
    try:
        yield json.loads(child.stdout.readline())
        child.stdin.close()
        assert child.wait(timeout=20) == 0
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=10)


def test_a_private_room_never_reaches_the_hub(tmp_path: Path) -> None:
    with serving() as hub:
        sign_in(tmp_path / "data", hub.url)
        # Not even through the environment: only the option someone typed shares a room.
        with hosting(tmp_path, PLURAL_CHANNEL=hub.channel) as ready:
            assert ready["type"] == "ready"
        assert hub.seen == []
        assert hub.rooms() == []


def test_a_shared_room_is_shown_goes_offline_and_stays_removed(tmp_path: Path) -> None:
    with serving() as hub:
        sign_in(tmp_path / "data", hub.url)
        with hosting(tmp_path, "--channel", hub.channel, "--title", "Fix login") as ready:
            room = ready["room"]
            assert "notes" not in ready
            [shown] = hub.rooms()
            assert (shown["id"], shown["status"]) == (room, "idle")
            assert (shown["title"], shown["repo"]) == ("Fix login", "project")
            assert (shown["owner_account_id"], shown["host_machine"][:2]) == ("a_dev", "m_")
            # Whoever joins from the hub expects the key this host puts in its own links.
            assert parse_qs(urlsplit(str(ready["host_link"])).query)["key"] == [shown["host_key"]]
        assert hub.rooms()[0]["status"] == "offline"

        # Resumed without saying so again: it reports, keeps its title and creates nothing.
        hub.seen.clear()
        with hosting(tmp_path, "--room", room):
            [shown] = hub.rooms()
            assert (shown["status"], shown["title"]) == ("idle", "Fix login")
        rooms = {method for method, path in hub.seen if "/rooms/" in path}
        assert rooms == {"PATCH", "GET"}
        # It reads its connectors' tools (ADR 0030), its team's skills (ADR 0031) and Plural's
        # questions (ADR 0033).
        shown_at = f"/v1/channels/{hub.channel}/rooms/{room}"
        assert {path for method, path in hub.seen if method == "GET" and "/rooms/" in path} == {
            f"{shown_at}/connector-tools",
            f"{shown_at}/skills",
            f"{shown_at}/questions",
        }
        # The room reads what its organization and channel pinned for its agent (ADR 0027).
        assert ("GET", f"/v1/channels/{hub.channel}/context/brief") in hub.seen

        path = f"/v1/channels/{hub.channel}/rooms/{room}"
        assert hub.direct.delete(path, headers=OWNER).status_code == 204
        with hosting(tmp_path, "--room", room) as ready:
            assert "no longer shown" in ready["notes"][0]
        assert hub.rooms() == []

        hub.seen.clear()
        with hosting(tmp_path, "--room", room):
            pass
        assert hub.seen == [], "it is private again"


def test_the_fake_hub_refuses_a_request_the_key_did_not_sign(tmp_path: Path) -> None:
    with serving() as hub:
        data = tmp_path / "data"
        sign_in(data, hub.url)
        held = AccountStore(data).load()
        assert held is not None
        other = Identity.load_or_create(tmp_path / "other_key")
        path = "/v1/orgs"
        stamp = int(time.time())
        proof = authorization(
            other, held.certificate, "GET", path, b"", timestamp=stamp, nonce="n1"
        )
        assert hub.direct.get(path, headers={"authorization": proof}).status_code == 401


def test_a_refused_share_says_so_and_the_room_still_starts(tmp_path: Path) -> None:
    with serving() as hub:
        sign_in(tmp_path / "data", hub.url)
        with hosting(tmp_path, "--channel", "ch_missing") as ready:
            assert "was not shared" in ready["notes"][0]
        assert hub.rooms() == []


def test_sharing_needs_a_signed_in_computer(tmp_path: Path) -> None:
    child = start_host(tmp_path, "--channel", "ch_any")
    _, errors = child.communicate(timeout=30)
    assert child.returncode == 1
    assert "plural login" in errors


class Memory:
    def __init__(self) -> None:
        self.values: dict[str, str] = {}

    async def meta(self, key: str) -> str | None:
        return self.values.get(key)

    async def set_meta(self, key: str, value: str) -> None:
        self.values[key] = value


class Answers:
    machine = "m_dev"
    account = "a_dev dev@example.com"

    def __init__(self) -> None:
        self.error: Exception | None = None
        self.sent: list[str] = []
        self.bodies: list[object] = []

    async def request(self, method: str, path: str, body: object) -> bytes:
        self.sent.append(method)
        self.bodies.append(body)
        if self.error is not None:
            raise self.error
        return b""


async def open_presence(
    tmp_path: Path, hub: Answers, memory: Memory, channel: str | None
) -> HubPresence | None:
    settings = HostSettings(workspace=tmp_path, data_dir=tmp_path, channel=channel)
    state = SessionState()
    return await open_hub_presence(settings, ROOM, memory, lambda: state, client=hub)


async def test_an_unreachable_hub_and_a_full_plan_are_waited_out(tmp_path: Path) -> None:
    hub, memory = Answers(), Memory()
    presence = await open_presence(tmp_path, hub, memory, "ch_one")
    assert presence is not None

    hub.error = HubUnreachable("offline")
    assert await presence.step() is not None
    hub.error = None
    assert await presence.step() is None
    assert hub.sent == ["PUT", "PUT"]
    assert await presence.step() is None, "nothing changed and no heartbeat is due"
    assert hub.sent == ["PUT", "PUT"]

    resumed = await open_presence(tmp_path, hub, memory, None)
    assert resumed is not None
    hub.error = HubRefused(409, "over_limit", "upgrade")
    assert await resumed.step() is not None
    assert not resumed.stopped
    assert hub.sent[-1] == "PATCH"


async def test_a_room_another_account_shared_is_not_forgotten(tmp_path: Path) -> None:
    hub, memory = Answers(), Memory()
    presence = await open_presence(tmp_path, hub, memory, "ch_one")
    assert presence is not None
    assert await presence.step() is None

    # Somebody else signed in on this computer: the hub shows them no such room.
    hub.account, hub.error = "a_two two@example.com", HubRefused(404, "not_found", "no such room")
    resumed = await open_presence(tmp_path, hub, memory, None)
    assert resumed is not None
    said = await resumed.step()
    assert said is not None
    assert "sign in as them" in said
    assert "dev@example.com" in said
    assert not resumed.stopped
    assert memory.values["hub_channel"] == "ch_one"

    hub.account = "a_dev new-address@example.com"
    assert "no longer shown" in (await resumed.step() or "")
    assert memory.values["hub_channel"] == ""


async def test_a_hub_from_before_the_host_key_still_shows_the_room(tmp_path: Path) -> None:
    class Older(Answers):
        async def request(self, method: str, path: str, body: object) -> bytes:
            assert isinstance(body, BaseModel)
            refused = "host_key" in body.model_fields_set
            self.error = HubRefused(422, "invalid_body", "not valid") if refused else None
            return await super().request(method, path, body)

    hub, state = Older(), SessionState()
    settings = HostSettings(workspace=tmp_path, data_dir=tmp_path, channel="ch_one")
    presence = await open_hub_presence(
        settings, ROOM, Memory(), lambda: state, client=hub, host_key="A" * 43
    )
    assert presence is not None
    assert await presence.step() is None
    assert hub.sent == ["PUT", "PUT"], "asked again without the key, once"
    assert not presence.stopped


async def test_a_restricted_room_is_published_that_way_the_first_time(tmp_path: Path) -> None:
    hub = Answers()
    settings = HostSettings(
        workspace=tmp_path, data_dir=tmp_path, channel="ch_one", audience=RoomVisibility.HIDDEN
    )
    state = SessionState()
    presence = await open_hub_presence(settings, ROOM, Memory(), lambda: state, client=hub)
    assert presence is not None
    assert await presence.step() is None

    published = hub.bodies[0]
    assert isinstance(published, SharedRoomPublish)
    assert published.visibility == RoomVisibility.HIDDEN


async def test_a_room_started_without_a_title_is_named_by_its_first_prompt(tmp_path: Path) -> None:
    hub = Answers()
    presence = await open_presence(tmp_path, hub, Memory(), "ch_one")
    assert presence is not None
    assert await presence.step() is None
    first = hub.bodies[0]
    assert isinstance(first, SharedRoomPublish)
    assert first.title is None

    store = await SqliteEventStore.open(session_path(tmp_path, ROOM))
    await store.append(
        PromptAccepted(
            prompt_id="pm_1",
            author_id="p_host",
            text="> a line someone quoted\nfix the login bug\nplease",
            delivery=Delivery.NOW,
            provenance=Provenance(
                initiator_id="p_host", initiator_role=Role.HOST, origin=Origin.DIRECT
            ),
        ),
        event_id="e_1",
        ts=datetime.now(UTC),
        actor_id="p_host",
    )
    await store.close()
    assert await presence.step() is None
    named = hub.bodies[-1]
    assert isinstance(named, SharedRoomUpdate)
    assert named.title == "fix the login bug"

    # The agent named it since: the channel follows.
    presence.named("Login bug")
    assert await presence.step() is None
    renamed = hub.bodies[-1]
    assert isinstance(renamed, SharedRoomUpdate)
    assert renamed.title == "Login bug"


def test_a_fork_of_a_shared_room_is_private(tmp_path: Path) -> None:
    source = session_path(tmp_path, ROOM)
    source.parent.mkdir(parents=True)
    with closing(sqlite3.connect(source)) as db, db:
        db.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
        db.execute("INSERT INTO meta VALUES ('hub_channel', 'ch_one')")

    copy = fork_session(tmp_path, ROOM, "r_01M8YEBM2X61TMYB864KMNXKBH", now=datetime.now(UTC))

    with closing(sqlite3.connect(copy)) as db:
        assert db.execute("SELECT value FROM meta WHERE key = 'hub_channel'").fetchone() is None


async def test_a_room_nobody_shared_has_no_hub_presence(tmp_path: Path) -> None:
    assert await open_presence(tmp_path, Answers(), Memory(), None) is None
