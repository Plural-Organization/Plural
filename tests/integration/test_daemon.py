import asyncio
import http.client
import json
import os
import socket
import sys
import tempfile
import urllib.error
import urllib.request
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from tests.e2e.support import free_port

from plural.agent_setup import AgentSetup
from plural.bridge.service import BridgeService
from plural.daemon.app import create_app
from plural.daemon.folders import FolderPickerUnavailable, Folders
from plural.daemon.github import GitHub
from plural.daemon.local import DOOR_HEADER
from plural.daemon.rooms import Rooms
from plural.daemon.serve import DaemonServer
from plural.daemon.terminal import TerminalUnavailable
from plural.host.account import AccountStore, Entitlement
from plural.protocol.commands import ClientInfo
from plural.protocol.entitlement import EntitlementClaims
from plural.protocol.events import ParticipantJoined
from plural.protocol.models import Participant, Role
from plural.protocol.ticket import TicketClaims
from plural.security.accounts_key import AccountsKey
from plural.security.entitlement import EntitlementVerifier
from plural.security.tokens import b64encode
from plural.storage.running import announce
from plural.storage.sessions import session_path
from plural.storage.sqlite_store import SqliteEventStore

WEB = "https://web.example.com"

FAKE_HOST = """
import json, os, sys
if "break_it" in " ".join(sys.argv):
    sys.stderr.write("no provider configured")
    sys.exit(3)
room = "r_" + sys.argv[sys.argv.index("--workspace") + 1][-6:].replace("/", "")
if "--room" in sys.argv:
    room = sys.argv[sys.argv.index("--room") + 1]
ready = {
    "type": "ready", "room": room, "guest_link": "wss://relay.example/r_x",
    "host_link": "wss://relay.example/r_x?token=t", "import_url": None,
    "local_link": "ws://127.0.0.1:1/r_x?token=t",
    "version": "0", "protocol": 1,
}
if "PLURAL_TAKEOVER" in os.environ:
    ready["notes"] = ["the session was on commit abc1234, this folder is at def5678"]
print(json.dumps(ready), flush=True)
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, "argv.jsonl"), "a") as file:
    file.write(json.dumps(sys.argv[1:]) + "\\n")
log = os.path.join(here, "received.jsonl")
for line in sys.stdin:
    request = json.loads(line)
    with open(log, "a") as file:
        file.write(line)
    config = request.get("config", {})
    if config.get("model") == "refuse":
        reply = {"type": "result", "id": request["id"], "ok": False, "error": "not installed"}
    elif request["type"] == "relay_off" and os.path.exists(os.path.join(here, "refuse_relay")):
        reply = {"type": "result", "id": request["id"], "ok": False, "error": "shared in a channel"}
    elif request["type"] in ("relay_on", "relay_off"):
        base = "wss://relay.example/r_x" if request["type"] == "relay_on" else "ws://127.0.0.1:1/r_x"
        reply = {"type": "result", "id": request["id"], "ok": True,
                 "host_link": base + "?token=t", "guest_link": base + "?join=j"}
    else:
        label = f"{config.get('provider_name')} · {config.get('model') or 'default'}"
        reply = {"type": "result", "id": request["id"], "ok": True, "agent": label}
    print(json.dumps(reply), flush=True)
"""


def sign(key: Ed25519PrivateKey, claims: EntitlementClaims | TicketClaims) -> str:
    body = claims.model_dump_json().encode()
    return f"{b64encode(body)}.{b64encode(key.sign(body))}"


class Picker:
    def __init__(self) -> None:
        self.answer: Path | None = None
        self.unavailable = False

    async def pick(self) -> Path | None:
        if self.unavailable:
            raise FolderPickerUnavailable("no dialog here")
        return self.answer


class Confirm:
    """The person at the computer, answering the system's own question."""

    def __init__(self) -> None:
        self.answer = False
        self.asked: list[str] = []

    async def ask(self, question: str) -> bool:
        self.asked.append(question)
        return self.answer


class Terminal:
    def __init__(self) -> None:
        self.ran: list[str] = []
        self.unavailable = False

    async def run(self, command: str) -> None:
        if self.unavailable:
            raise TerminalUnavailable("no terminal here")
        self.ran.append(command)


class Git:
    """git on this computer, as far as a clone goes: it makes the folder and nothing else."""

    def __init__(self) -> None:
        self.cloned: list[str] = []
        # What `gh` answers, by its first two words; a word that is missing fails.
        self.gh: dict[str, str] = {}
        self.asked: list[list[str]] = []
        self.fed: list[bytes] = []

    async def __call__(
        self, argv: list[str], env: dict[str, str], timeout: float, stdin: bytes = b""
    ) -> tuple[int, str, str]:
        if "clone" in argv:
            self.cloned.append(argv[-2])
            await asyncio.to_thread(Path(argv[-1]).mkdir, parents=True)
            return 0, "", ""
        if argv[0] == "gh":
            self.asked.append(argv[1:])
            if stdin:
                self.fed.append(stdin)
            answer = self.gh.get(" ".join(argv[1:3]))
            return (1, "", "") if answer is None else (0, answer, "")
        return 1, "", ""


@dataclass(slots=True)
class Daemon:
    url: str
    port: int
    accounts: Ed25519PrivateKey
    picker: Picker
    now: datetime
    agent: AgentSetup
    terminal: Terminal
    received: Path
    confirm: Confirm
    git: Git
    socket: Path | None = None

    def host_arguments(self) -> list[list[str]]:
        """The arguments each host was started with, oldest first."""
        argv = self.received.parent / "argv.jsonl"
        return [json.loads(line) for line in argv.read_text().splitlines()] if argv.exists() else []

    def sent_to_host(self) -> list[dict[str, Any]]:
        """What the daemon wrote down the host's control channel, oldest first."""
        if not self.received.exists():
            return []
        return [json.loads(line) for line in self.received.read_text().splitlines()]

    def ticket(self, account: str = "a_me", *, nonce: str | None = None, expires: int = 60) -> str:
        nonce = nonce or f"n{len(str(id(object())))}{asyncio.get_event_loop().time()}"
        claims = TicketClaims(
            account=account, nonce=nonce, iat=self.now, exp=self.now + timedelta(seconds=expires)
        )
        return sign(self.accounts, claims)

    async def local(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        *,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, Any]]:
        """A request on the socket, as an app on this computer makes it."""
        assert self.socket is not None
        sock_file = self.socket

        def run() -> tuple[int, dict[str, Any]]:
            connection = UnixConnection(sock_file)
            try:
                data = json.dumps(body).encode() if body is not None else None
                connection.request(
                    method,
                    path,
                    body=data,
                    headers={"Content-Type": "application/json", **(headers or {})},
                )
                response = connection.getresponse()
                raw = response.read()
                return response.status, json.loads(raw) if raw else {}
            finally:
                connection.close()

        return await asyncio.to_thread(run)

    async def call(
        self,
        method: str,
        path: str,
        *,
        origin: str | None = WEB,
        host: str | None = None,
        ticket: str | None = None,
        body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, Any], dict[str, str]]:
        def run() -> tuple[int, dict[str, Any], dict[str, str]]:
            sent = {"Host": host or f"127.0.0.1:{self.port}", **(headers or {})}
            if origin is not None:
                sent["Origin"] = origin
            if ticket is not None:
                sent["Authorization"] = f"Bearer {ticket}"
            data = json.dumps(body).encode() if body is not None else None
            if data is not None:
                sent["Content-Type"] = "application/json"
            request = urllib.request.Request(
                self.url + path, data=data, method=method, headers=sent
            )
            try:
                with urllib.request.urlopen(request, timeout=10) as response:
                    raw = response.read()
                    return (
                        response.status,
                        json.loads(raw) if raw else {},
                        {k.lower(): v for k, v in response.headers.items()},
                    )
            except urllib.error.HTTPError as error:
                raw = error.read()
                return (
                    error.code,
                    json.loads(raw) if raw else {},
                    {k.lower(): v for k, v in error.headers.items()},
                )

        return await asyncio.to_thread(run)


class UnixConnection(http.client.HTTPConnection):
    """The way an app of this computer takes to the daemon: its socket, or on Windows the port
    and the secret its door file names (ADR 0041)."""

    def __init__(self, path: Path) -> None:
        super().__init__("localhost", timeout=10)
        self._path = path

    def _door(self) -> dict[str, Any]:
        return json.loads(self._path.read_text(encoding="utf-8"))

    def putrequest(
        self, method: str, url: str, skip_host: bool = False, skip_accept_encoding: bool = False
    ) -> None:
        super().putrequest(method, url, skip_host, skip_accept_encoding)
        if sys.platform == "win32":
            self.putheader(DOOR_HEADER, self._door()["secret"])

    def connect(self) -> None:
        if sys.platform == "win32":
            self.sock = socket.create_connection(("127.0.0.1", self._door()["port"]), timeout=10)
            return
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(10)
        sock.connect(os.fspath(self._path))
        self.sock = sock


@asynccontextmanager
async def running_daemon(
    tmp_path: Path,
    *,
    linked: bool = True,
    limit: int = 5,
    local_socket: bool = False,
    key: AccountsKey | None = None,
) -> AsyncGenerator[Daemon]:
    accounts = Ed25519PrivateKey.generate()
    now = datetime.now(UTC)
    store = AccountStore(tmp_path / "state")
    if linked:
        certificate = sign(
            accounts,
            EntitlementClaims(account="a_me", key="hostkey", iat=now, exp=now + timedelta(days=7)),
        )
        store.save(
            Entitlement(
                accounts="https://accounts.example",
                email="alia@example.com",
                certificate=certificate,
                expires_at=now + timedelta(days=7),
            )
        )
    script = tmp_path / "fake_host.py"
    script.write_text(FAKE_HOST)
    picker = Picker()
    agent = AgentSetup(tmp_path / "state", environ={})
    terminal = Terminal()
    key = key or AccountsKey(
        "https://accounts.example", fetch=lambda _: EntitlementVerifier(accounts.public_key())
    )
    port = free_port()
    confirm = Confirm()
    git = Git()
    app = create_app(
        store,
        key,
        port=port,
        origins=(WEB + "/",),
        folders=Folders(picker),
        github=GitHub(tmp_path / "Plural", run=git, which=lambda name: name),
        rooms=Rooms([sys.executable, str(script)], limit=limit),
        agent=agent,
        terminal=terminal,
        bridges=BridgeService(
            tmp_path / "state", rooms=lambda: [], client=ClientInfo(kind="test", version="0")
        ),
        clock=lambda: now,
        confirm=confirm,
    )
    # A socket path is short (104 bytes on a Mac), which a test's temporary path is not.
    socket_dir = tempfile.TemporaryDirectory(prefix="pl-") if local_socket else None
    socket_file = Path(socket_dir.name) / "daemon.sock" if socket_dir is not None else None
    server = DaemonServer(app, port=port, socket_path=socket_file)
    task = asyncio.create_task(server.serve())
    async with asyncio.timeout(10):
        while not (server.started and key.ready):
            await asyncio.sleep(0.01)
    try:
        yield Daemon(
            f"http://127.0.0.1:{port}",
            port,
            accounts,
            picker,
            now,
            agent,
            terminal,
            tmp_path / "received.jsonl",
            confirm,
            git,
            socket_file,
        )
    finally:
        server.stop()
        await task
        if socket_dir is not None:
            socket_dir.cleanup()


async def test_anyone_may_ask_whether_a_daemon_is_here_and_nothing_else(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, body, _ = await daemon.call("GET", "/v1/status", origin=None)
        assert (status, body["daemon"], body["linked"]) == (200, True, True)
        status, body, _ = await daemon.call("GET", "/v1/account", origin=None)
        assert (status, body["error"]["code"]) == (403, "no_origin")


async def test_a_page_on_another_origin_or_a_rebound_name_is_refused(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, body, _ = await daemon.call("GET", "/v1/status", origin="https://evil.example")
        assert (status, body["error"]["code"]) == (403, "bad_origin")
        status, body, _ = await daemon.call("GET", "/v1/status", host=f"evil.example:{daemon.port}")
        assert (status, body["error"]["code"]) == (403, "bad_host")
        status, _, _ = await daemon.call("GET", "/v1/status", host=f"localhost:{daemon.port}")
        assert status == 200


async def test_the_web_client_gets_cors_headers_and_a_preflight_answer(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, _, headers = await daemon.call(
            "OPTIONS",
            "/v1/rooms",
            headers={
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization",
            },
        )
        assert status == 204
        assert headers["access-control-allow-origin"] == WEB
        assert "authorization" in headers["access-control-allow-headers"]
        assert headers["access-control-allow-private-network"] == "true"
        _, _, answer = await daemon.call("GET", "/v1/status")
        assert answer["access-control-allow-origin"] == WEB


async def test_only_a_fresh_ticket_for_this_computers_account_gets_in(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        ticket = daemon.ticket(nonce="once")
        status, body, _ = await daemon.call("GET", "/v1/account", ticket=ticket)
        assert (status, body["email"]) == (200, "alia@example.com")
        status, body, _ = await daemon.call("GET", "/v1/account", ticket=ticket)
        assert (status, body["error"]["code"]) == (401, "ticket_used")
        status, body, _ = await daemon.call("GET", "/v1/account")
        assert (status, body["error"]["code"]) == (401, "no_ticket")
        status, body, _ = await daemon.call("GET", "/v1/account", ticket=daemon.ticket(expires=-1))
        assert (status, body["error"]["code"], body["error"]["reason"]) == (
            401,
            "bad_ticket",
            "expired",
        )
        forged = sign(
            Ed25519PrivateKey.generate(),
            TicketClaims(
                account="a_me", nonce="x", iat=daemon.now, exp=daemon.now + timedelta(seconds=60)
            ),
        )
        status, body, _ = await daemon.call("GET", "/v1/account", ticket=forged)
        assert (status, body["error"]["code"], body["error"]["reason"]) == (
            401,
            "bad_ticket",
            "forged",
        )
        status, body, _ = await daemon.call("GET", "/v1/account", ticket=daemon.ticket("a_other"))
        assert (status, body["error"]["code"]) == (403, "wrong_account")
        # Whose computer it is stays with the person at it.
        assert "alia@example.com" not in json.dumps(body)


async def test_a_ticket_for_the_relay_does_not_open_the_daemon(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        claims = TicketClaims.model_validate(
            {
                "aud": "remote",
                "account": "a_me",
                "nonce": "remote-1",
                "iat": daemon.now,
                "exp": daemon.now + timedelta(seconds=60),
            }
        )
        status, body, _ = await daemon.call(
            "GET", "/v1/account", ticket=sign(daemon.accounts, claims)
        )
        assert (status, body["error"]["code"], body["error"]["reason"]) == (
            401,
            "bad_ticket",
            "wrong_audience",
        )


async def test_a_certificate_is_not_a_ticket(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        certificate = sign(
            daemon.accounts,
            EntitlementClaims(
                account="a_me", key="k", iat=daemon.now, exp=daemon.now + timedelta(days=7)
            ),
        )
        status, body, _ = await daemon.call("GET", "/v1/account", ticket=certificate)
        assert (status, body["error"]["code"]) == (401, "bad_ticket")


async def test_an_unlinked_computer_says_so(tmp_path: Path) -> None:
    async with running_daemon(tmp_path, linked=False) as daemon:
        _, body, _ = await daemon.call("GET", "/v1/status")
        assert body["linked"] is False
        status, body, _ = await daemon.call("GET", "/v1/account", ticket=daemon.ticket())
        assert (status, body["error"]["code"]) == (409, "not_linked")


async def test_a_room_starts_in_a_folder_the_person_picked_and_stops_on_request(
    tmp_path: Path,
) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path) as daemon:
        daemon.picker.answer = project
        status, picked, _ = await daemon.call(
            "POST", "/v1/folders/pick", ticket=daemon.ticket(nonce="a")
        )
        assert (status, picked["name"]) == (200, "project")
        status, room, _ = await daemon.call(
            "POST",
            "/v1/rooms",
            ticket=daemon.ticket(nonce="b"),
            body={"folder": picked["folder"], "title": "Spike"},
        )
        assert status == 201, room
        assert room["host_link"].startswith("wss://relay.example/")
        assert (room["folder"], room["title"]) == ("project", "Spike")
        _, listing, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket(nonce="c"))
        assert [item["room"] for item in listing["rooms"]] == [room["room"]]
        status, _, _ = await daemon.call(
            "DELETE", f"/v1/rooms/{room['room']}", ticket=daemon.ticket(nonce="d")
        )
        assert status == 204
        async with asyncio.timeout(10):
            while True:
                _, listing, _ = await daemon.call(
                    "GET",
                    "/v1/rooms",
                    ticket=daemon.ticket(nonce=f"e{asyncio.get_event_loop().time()}"),
                )
                if not listing["rooms"]:
                    break
                await asyncio.sleep(0.05)
        status, body, _ = await daemon.call(
            "DELETE", "/v1/rooms/r_none", ticket=daemon.ticket(nonce="f")
        )
        assert (status, body["error"]["code"]) == (404, "no_room")


async def test_a_running_room_is_closed_to_other_computers_and_opened_again(
    tmp_path: Path,
) -> None:
    async with running_daemon(tmp_path) as daemon:
        daemon.picker.answer = tmp_path
        _, picked, _ = await daemon.call(
            "POST", "/v1/folders/pick", ticket=daemon.ticket(nonce="a")
        )
        _, room, _ = await daemon.call(
            "POST", "/v1/rooms", ticket=daemon.ticket(nonce="b"), body={"folder": picked["folder"]}
        )
        assert room["local_link"] == "ws://127.0.0.1:1/r_x?token=t"
        path = f"/v1/rooms/{room['room']}/relay"
        status, closed, _ = await daemon.call("DELETE", path, ticket=daemon.ticket(nonce="c"))
        assert (status, closed["host_link"]) == (200, room["local_link"])
        _, listing, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket(nonce="d"))
        assert listing["rooms"][0]["guest_link"] == "ws://127.0.0.1:1/r_x?join=j"
        status, opened, _ = await daemon.call("PUT", path, ticket=daemon.ticket(nonce="e"))
        assert (status, opened["host_link"]) == (200, "wss://relay.example/r_x?token=t")
        assert opened["local_link"] == room["local_link"]

        (tmp_path / "refuse_relay").touch()
        status, body, _ = await daemon.call("DELETE", path, ticket=daemon.ticket(nonce="f"))
        assert (status, body["error"]["code"]) == (409, "relay_failed")
        assert "shared in a channel" in body["error"]["message"]
        status, body, _ = await daemon.call(
            "PUT", "/v1/rooms/r_none/relay", ticket=daemon.ticket(nonce="g")
        )
        assert (status, body["error"]["code"]) == (404, "no_room")
        status, _, _ = await daemon.call("PUT", path)
        assert status == 401


async def test_a_path_from_the_browser_is_not_a_folder(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        for named in (str(tmp_path), "/etc", "f_unknown"):
            status, body, _ = await daemon.call(
                "POST", "/v1/rooms", ticket=daemon.ticket(nonce=f"p{named}"), body={"folder": named}
            )
            assert (status, body["error"]["code"]) == (400, "unknown_folder")


async def test_closing_the_dialog_and_a_missing_dialog_are_told_apart(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, body, _ = await daemon.call(
            "POST", "/v1/folders/pick", ticket=daemon.ticket(nonce="a")
        )
        assert (status, body["folder"]) == (200, None)
        daemon.picker.unavailable = True
        status, body, _ = await daemon.call(
            "POST", "/v1/folders/pick", ticket=daemon.ticket(nonce="b")
        )
        assert (status, body["error"]["code"]) == (409, "no_folder_dialog")


async def test_a_host_that_fails_to_start_says_why_and_the_room_limit_holds(tmp_path: Path) -> None:
    good = tmp_path / "good"
    bad = tmp_path / "break_it"
    good.mkdir()
    bad.mkdir()
    async with running_daemon(tmp_path, limit=1) as daemon:
        daemon.picker.answer = bad
        _, failing, _ = await daemon.call(
            "POST", "/v1/folders/pick", ticket=daemon.ticket(nonce="a")
        )
        status, body, _ = await daemon.call(
            "POST", "/v1/rooms", ticket=daemon.ticket(nonce="b"), body={"folder": failing["folder"]}
        )
        assert (status, body["error"]["code"]) == (409, "host_failed")
        assert "no provider configured" in body["error"]["message"]
        daemon.picker.answer = good
        _, ok, _ = await daemon.call("POST", "/v1/folders/pick", ticket=daemon.ticket(nonce="c"))
        assert (
            await daemon.call(
                "POST", "/v1/rooms", ticket=daemon.ticket(nonce="d"), body={"folder": ok["folder"]}
            )
        )[0] == 201
        status, body, _ = await daemon.call(
            "POST", "/v1/rooms", ticket=daemon.ticket(nonce="e"), body={"folder": ok["folder"]}
        )
        assert (status, body["error"]["code"]) == (409, "too_many_rooms")


OWN_LINK = "wss://relay.example/r_handover1?token=" + "t" * 40


async def test_a_room_is_taken_over_with_the_persons_own_link_in_a_folder_they_picked(
    tmp_path: Path,
) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, project, "a")
        status, room, _ = await daemon.call(
            "POST",
            "/v1/rooms/takeover",
            ticket=daemon.ticket(nonce="b"),
            body={"folder": folder, "link": OWN_LINK},
        )
        assert status == 201, room
        # What the host says about the new folder reaches the page, so it can be shown.
        assert room["notes"] == ["the session was on commit abc1234, this folder is at def5678"]
        arguments = daemon.host_arguments()[0]
        # The link is the person's own pass: a process shows its arguments to every user here.
        assert OWN_LINK not in arguments
        assert arguments[arguments.index("--workspace") + 1] == str(project)
        # The room is listed like any other, so it can be stopped like one.
        _, listing, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket(nonce="c"))
        assert [item["room"] for item in listing["rooms"]] == [room["room"]]


@pytest.mark.parametrize(
    "link",
    [
        "https://relay.example/r_handover1?token=" + "t" * 40,  # not a room address
        "wss://relay.example/r_handover1?invite=" + "i" * 40,  # an invite is not their own seat
        "wss://relay.example/not-a-room?token=" + "t" * 40,
        "short",
    ],
)
async def test_a_takeover_needs_a_link_that_is_the_persons_own_seat_in_a_room(
    tmp_path: Path, link: str
) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, project, "a")
        status, body, _ = await daemon.call(
            "POST",
            "/v1/rooms/takeover",
            ticket=daemon.ticket(nonce="b"),
            body={"folder": folder, "link": link},
        )
        assert status == 400, body
        assert daemon.host_arguments() == []


async def test_a_takeover_needs_a_folder_the_person_picked(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        for named in (str(tmp_path), "f_unknown"):
            status, body, _ = await daemon.call(
                "POST",
                "/v1/rooms/takeover",
                ticket=daemon.ticket(nonce=f"n{named[-4:]}"),
                body={"folder": named, "link": OWN_LINK},
            )
            assert (status, body["error"]["code"]) == (400, "unknown_folder")
        assert daemon.host_arguments() == []


@pytest.mark.parametrize(
    "path", ["/v1/folders/pick", "/v1/rooms", "/v1/rooms/takeover", "/v1/github/clone"]
)
async def test_every_action_needs_a_ticket(tmp_path: Path, path: str) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, body, _ = await daemon.call("POST", path, body={"folder": "x", "repo": "octo/app"})
        assert (status, body["error"]["code"]) == (401, "no_ticket")
        status, body, _ = await daemon.call("GET", "/v1/github/repos")
        assert (status, body["error"]["code"]) == (401, "no_ticket")
        assert daemon.git.cloned == []


async def test_a_clone_is_named_like_a_picked_folder_and_its_path_kept_from_the_page(
    tmp_path: Path,
) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, body, _ = await daemon.call(
            "POST", "/v1/github/clone", ticket=daemon.ticket(nonce="c"), body={"repo": "octo/app"}
        )
        assert status == 200, body
        assert (body["name"], body["cloned"], "path" in body) == ("app", True, False)
        assert daemon.git.cloned == ["https://github.com/octo/app.git"]
        status, room, _ = await daemon.call(
            "POST", "/v1/rooms", ticket=daemon.ticket(nonce="r"), body={"folder": body["folder"]}
        )
        assert status == 201, room
        status, body, _ = await daemon.call(
            "POST", "/v1/github/clone", ticket=daemon.ticket(nonce="b"), body={"repo": "../x"}
        )
        assert (status, body["error"]["code"]) == (400, "bad_repo")
        assert daemon.git.cloned == ["https://github.com/octo/app.git"]


# --- the agent ---------------------------------------------------------------------------------

KEY = "sk-ant-api03-0123456789abcdefghijklmnop"


async def picked(daemon: Daemon, folder: Path, nonce: str) -> str:
    await asyncio.to_thread(folder.mkdir, exist_ok=True)
    daemon.picker.answer = folder
    _, body, _ = await daemon.call("POST", "/v1/folders/pick", ticket=daemon.ticket(nonce=nonce))
    return str(body["folder"])


async def test_every_agent_call_needs_a_ticket(tmp_path: Path) -> None:
    calls = [
        ("GET", "/v1/agent", None),
        ("PUT", "/v1/agent", {"agent": {"preset": "demo"}}),
        ("PUT", "/v1/agent/key", {"preset": "anthropic", "key": KEY}),
        ("DELETE", "/v1/agent/key/anthropic", None),
        ("POST", "/v1/agent/test", {"choice": {"preset": "demo"}}),
        ("POST", "/v1/agent/install", {"tool": "claude"}),
        ("POST", "/v1/agent/sign-in", {"tool": "claude"}),
        ("PUT", "/v1/rooms/r_x/agent", {"agent": {"preset": "demo"}}),
    ]
    async with running_daemon(tmp_path) as daemon:
        for method, path, body in calls:
            status, answer, _ = await daemon.call(method, path, body=body)
            assert (status, answer["error"]["code"]) == (401, "no_ticket"), (method, path)
            status, answer, _ = await daemon.call(method, path, body=body, origin=None)
            assert (status, answer["error"]["code"]) == (403, "no_origin"), (method, path)
    assert daemon.terminal.ran == []


async def test_the_preflight_allows_the_methods_the_agent_screen_uses(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        _, _, headers = await daemon.call(
            "OPTIONS",
            "/v1/agent",
            headers={"Access-Control-Request-Method": "PUT"},
        )
        assert "PUT" in headers["access-control-allow-methods"]


async def test_a_key_goes_in_and_the_catalog_only_says_it_is_there(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, answer, _ = await daemon.call(
            "PUT",
            "/v1/agent/key",
            ticket=daemon.ticket(nonce="k"),
            body={"preset": "anthropic", "key": KEY},
        )
        assert (status, answer) == (204, {})
        status, catalog, _ = await daemon.call("GET", "/v1/agent", ticket=daemon.ticket(nonce="c"))
        assert status == 200
        assert KEY not in json.dumps(catalog)
        anthropic = next(entry for entry in catalog["presets"] if entry["id"] == "anthropic")
        assert (anthropic["key"]["set"], anthropic["key"]["source"]) == (True, "saved")
        assert {entry["id"] for entry in catalog["presets"]} >= {
            "claude_code",
            "codex_cli",
            "ollama",
        }
        status, answer, _ = await daemon.call(
            "PUT",
            "/v1/agent/key",
            ticket=daemon.ticket(nonce="bad"),
            body={"preset": "anthropic", "key": "two words"},
        )
        assert (status, answer["error"]["code"]) == (400, "bad_key")
        status, _, _ = await daemon.call(
            "DELETE", "/v1/agent/key/anthropic", ticket=daemon.ticket(nonce="d")
        )
        assert status == 204
        assert daemon.agent.store.key("anthropic") is None


async def test_a_room_runs_the_agent_the_page_chose_with_a_key_the_page_never_sent(
    tmp_path: Path,
) -> None:
    async with running_daemon(tmp_path) as daemon:
        daemon.agent.set_key("anthropic", KEY)
        folder = await picked(daemon, tmp_path / "project", "a")
        status, room, _ = await daemon.call(
            "POST",
            "/v1/rooms",
            ticket=daemon.ticket(nonce="b"),
            body={
                "folder": folder,
                "agent": {"preset": "anthropic", "model": "claude-opus-5-5"},
            },
        )
        assert status == 201, room
        assert room["agent"] == "Anthropic · claude-opus-5-5"
        (configure,) = daemon.sent_to_host()
        assert configure["type"] == "configure"
        assert configure["config"]["preset"] == "anthropic"
        assert configure["config"]["api_key"] == KEY
        assert KEY not in json.dumps(room)


async def test_a_room_without_a_choice_uses_the_computers_agent(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, tmp_path / "project", "a")
        status, room, _ = await daemon.call(
            "POST", "/v1/rooms", ticket=daemon.ticket(nonce="b"), body={"folder": folder}
        )
        assert status == 201, room
        assert room["agent"].startswith("Demo")


async def test_an_agent_that_is_not_ready_starts_no_host(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, tmp_path / "project", "a")
        status, body, _ = await daemon.call(
            "POST",
            "/v1/rooms",
            ticket=daemon.ticket(nonce="b"),
            body={"folder": folder, "agent": {"preset": "anthropic"}},
        )
        assert (status, body["error"]["code"]) == (409, "agent_not_ready")
        assert "API key" in body["error"]["message"]
        assert daemon.sent_to_host() == []
        _, listing, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket(nonce="c"))
        assert listing["rooms"] == []


async def test_a_host_that_refuses_the_agent_is_stopped_and_says_why(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, tmp_path / "project", "a")
        status, body, _ = await daemon.call(
            "POST",
            "/v1/rooms",
            ticket=daemon.ticket(nonce="b"),
            body={"folder": folder, "agent": {"preset": "codex_cli", "model": "refuse"}},
        )
        assert (status, body["error"]["code"]) == (409, "agent_failed")
        assert body["error"]["message"] == "not installed"
        _, listing, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket(nonce="c"))
        assert listing["rooms"] == []


async def test_a_running_rooms_agent_can_be_switched(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, tmp_path / "project", "a")
        _, room, _ = await daemon.call(
            "POST", "/v1/rooms", ticket=daemon.ticket(nonce="b"), body={"folder": folder}
        )
        status, switched, _ = await daemon.call(
            "PUT",
            f"/v1/rooms/{room['room']}/agent",
            ticket=daemon.ticket(nonce="c"),
            body={"agent": {"preset": "ollama", "model": "qwen3:4b"}},
        )
        assert (status, switched["agent"]) == (200, "Ollama (local) · qwen3:4b")
        status, body, _ = await daemon.call(
            "PUT",
            "/v1/rooms/r_none/agent",
            ticket=daemon.ticket(nonce="d"),
            body={"agent": {"preset": "demo"}},
        )
        assert (status, body["error"]["code"]) == (404, "no_room")
        _, listing, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket(nonce="e"))
        assert listing["rooms"][0]["agent"] == "Ollama (local) · qwen3:4b"
        # The switch is saved, so the session continued later starts with it; the failed one is not.
        saved = daemon.agent.current()
        assert (saved.preset, saved.model) == ("ollama", "qwen3:4b")
        assert daemon.agent.store.saved("ollama") == saved


async def test_the_computers_agent_is_saved_and_tested_from_the_page(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, body, _ = await daemon.call(
            "POST",
            "/v1/agent/test",
            ticket=daemon.ticket(nonce="t"),
            body={"choice": {"preset": "demo"}},
        )
        assert status == 200
        assert body["message"].startswith("answered in")
        status, body, _ = await daemon.call(
            "POST",
            "/v1/agent/test",
            ticket=daemon.ticket(nonce="u"),
            body={"choice": {"preset": "anthropic"}},
        )
        assert (status, body["error"]["code"]) == (409, "agent_failed")
        status, body, _ = await daemon.call(
            "PUT",
            "/v1/agent",
            ticket=daemon.ticket(nonce="v"),
            body={"agent": {"preset": "anthropic"}},
        )
        assert (status, body["error"]["code"]) == (409, "agent_not_ready")
        status, _, _ = await daemon.call(
            "PUT",
            "/v1/agent",
            ticket=daemon.ticket(nonce="w"),
            body={"agent": {"preset": "ollama", "model": "qwen3:4b"}},
        )
        assert status == 204
        assert daemon.agent.current().preset == "ollama"


async def test_signing_in_opens_a_terminal_with_a_command_the_daemon_chose(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, body, _ = await daemon.call(
            "POST", "/v1/agent/sign-in", ticket=daemon.ticket(nonce="a"), body={"tool": "claude"}
        )
        assert (status, body["command"]) == (200, "claude auth login")
        await daemon.call(
            "POST", "/v1/agent/sign-in", ticket=daemon.ticket(nonce="b"), body={"tool": "codex"}
        )
        assert daemon.terminal.ran == ["claude auth login", "codex login"]
        # A CLI that signs in on its first run is run itself; its instruction is never a command.
        status, body, _ = await daemon.call(
            "POST", "/v1/agent/sign-in", ticket=daemon.ticket(nonce="g"), body={"tool": "gemini"}
        )
        assert (status, body["command"]) == (200, "gemini")
        assert daemon.terminal.ran[-1] == "gemini"
        status, body, _ = await daemon.call(
            "POST", "/v1/agent/sign-in", ticket=daemon.ticket(nonce="c"), body={"tool": "rm -rf"}
        )
        assert (status, body["error"]["code"]) == (400, "bad_request")
        daemon.terminal.unavailable = True
        status, body, _ = await daemon.call(
            "POST", "/v1/agent/sign-in", ticket=daemon.ticket(nonce="d"), body={"tool": "claude"}
        )
        assert (status, body["error"]["code"], body["error"]["command"]) == (
            409,
            "no_terminal",
            "claude auth login",
        )


async def test_installing_needs_a_known_tool_or_extra(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        for nonce, body in (("a", {}), ("b", {"tool": "bash"}), ("c", {"extra": "evil"})):
            status, answer, _ = await daemon.call(
                "POST", "/v1/agent/install", ticket=daemon.ticket(nonce=nonce), body=body
            )
            assert (status, answer["error"]["code"]) == (400, "bad_request")


# --- the relay a room goes through -----------------------------------------------------------


def relay_of(arguments: list[str]) -> str | None:
    return arguments[arguments.index("--relay") + 1] if "--relay" in arguments else None


async def test_a_relay_a_page_names_is_ignored_and_the_room_goes_through_ours(
    tmp_path: Path,
) -> None:
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, tmp_path / "one", "a")
        status, _, _ = await daemon.call(
            "POST",
            "/v1/rooms",
            ticket=daemon.ticket(nonce="b"),
            body={"folder": folder, "relay": "wss://relay.example.org"},
        )
        assert status == 201
        (arguments,) = daemon.host_arguments()
        # No relay is named to the host: it goes through the Plural relay.
        assert relay_of(arguments) is None


async def test_a_room_is_shared_only_when_both_the_visibility_and_the_channel_say_so(
    tmp_path: Path,
) -> None:
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, tmp_path / "project", "a")

        async def start(nonce: str, **extra: Any) -> int:
            body = {"folder": folder, **extra}
            ticket = daemon.ticket(nonce=nonce)
            status, _, _ = await daemon.call("POST", "/v1/rooms", ticket=ticket, body=body)
            return status

        assert await start("b") == 201
        assert "--channel" not in daemon.host_arguments()[-1]
        assert await start("c", visibility="shared", channel="ch_1") == 201
        arguments = daemon.host_arguments()[-1]
        assert arguments[arguments.index("--channel") + 1] == "ch_1"

        refused: list[dict[str, Any]] = [
            {"channel": "ch_1"},
            {"visibility": "shared"},
            {"visibility": "private", "channel": "ch_1"},
            {"visibility": "shared", "channel": "--local"},
            {"visibility": "shared", "channel": "ch_1", "local": True},
        ]
        for index, extra in enumerate(refused):
            assert await start(f"r{index}", **extra) == 400, extra
        assert len(daemon.host_arguments()) == 2


async def test_a_new_room_takes_an_audience_in_a_channel_or_an_organization_of_its_own(
    tmp_path: Path,
) -> None:
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, tmp_path / "project", "a")
        _, status, _ = await daemon.call("GET", "/v1/status")
        assert status["audience"] is True

        async def start(nonce: str, **extra: Any) -> tuple[int, Any]:
            body = {"folder": folder, **extra}
            ticket = daemon.ticket(nonce=nonce)
            code, reply, _ = await daemon.call("POST", "/v1/rooms", ticket=ticket, body=body)
            return code, reply

        code, _ = await start("b", visibility="shared", channel="ch_1", audience="hidden")
        assert code == 201
        arguments = daemon.host_arguments()[-1]
        assert arguments[arguments.index("--audience") + 1] == "hidden"

        code, room = await start("c", organization="org_1")
        assert (code, room["organization"]) == (201, "org_1")
        arguments = daemon.host_arguments()[-1]
        assert arguments[arguments.index("--organization") + 1] == "org_1"
        assert "--channel" not in arguments

        refused: list[dict[str, Any]] = [
            {"audience": "hidden"},
            {"visibility": "shared", "channel": "ch_1", "audience": "everyone"},
            {"visibility": "shared", "channel": "ch_1", "organization": "org_1"},
            {"organization": "--local"},
        ]
        for index, extra in enumerate(refused):
            assert (await start(f"r{index}", **extra))[0] == 400, extra
        assert len(daemon.host_arguments()) == 2


async def keep_session(
    state: Path,
    room: str,
    *,
    workspace: Path | None,
    team: str | None = None,
    title: str = "Fix",
    local: bool = False,
) -> None:
    """A session this computer already keeps, as a host that has stopped leaves it."""
    store = await SqliteEventStore.open(session_path(state, room))
    try:
        await store.set_meta("title", title)
        await store.set_meta("team", team or "")
        if local:
            await store.set_meta("kept_here", "1")
        if workspace is not None:
            await store.set_meta("workspace", str(workspace))
        await store.append(
            ParticipantJoined(
                participant=Participant(id="p_host", name="alia", role=Role.HOST, connected=True)
            ),
            event_id=f"{room}-j",
            ts=datetime.now(UTC),
            actor_id="p_host",
        )
    finally:
        await store.close()


async def test_the_sessions_a_computer_keeps_are_offered_and_one_is_continued(
    tmp_path: Path,
) -> None:
    project = tmp_path / "project"
    project.mkdir()
    state = tmp_path / "state"
    await keep_session(state, "r_kept1", workspace=project, title="Login loop")
    await keep_session(state, "r_gone1", workspace=tmp_path / "deleted", title="Old")
    async with running_daemon(tmp_path) as daemon:
        status, listing, _ = await daemon.call(
            "GET", "/v1/sessions", ticket=daemon.ticket(nonce="a")
        )
        assert status == 200
        by_room = {item["room"]: item for item in listing["sessions"]}
        assert by_room["r_kept1"]["title"] == "Login loop"
        assert (by_room["r_kept1"]["folder"], by_room["r_kept1"]["available"]) == ("project", True)
        assert by_room["r_kept1"]["running"] is False
        assert by_room["r_kept1"]["shared"] is False
        assert by_room["r_gone1"]["available"] is False
        # What the page gets is a folder's name, never its path.
        assert str(tmp_path) not in json.dumps(listing)

        status, room, _ = await daemon.call(
            "POST", "/v1/sessions/r_kept1/resume", ticket=daemon.ticket(nonce="b")
        )
        assert status == 201, room
        assert room["room"] == "r_kept1"
        arguments = daemon.host_arguments()[-1]
        assert arguments[arguments.index("--room") + 1] == "r_kept1"
        assert arguments[arguments.index("--workspace") + 1] == str(project)
        _, listing, _ = await daemon.call("GET", "/v1/sessions", ticket=daemon.ticket(nonce="c"))
        assert {i["room"]: i["running"] for i in listing["sessions"]}["r_kept1"] is True
        # Asking again while it runs gives the same room back and starts nothing.
        status, again, _ = await daemon.call(
            "POST", "/v1/sessions/r_kept1/resume", ticket=daemon.ticket(nonce="d")
        )
        assert (status, again["room"]) == (200, "r_kept1")
        assert len(daemon.host_arguments()) == 1


async def test_a_continued_session_comes_back_with_its_own_agent(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    state = tmp_path / "state"
    await keep_session(state, "r_kept1", workspace=project, title="One")
    await keep_session(state, "r_kept2", workspace=project, title="Two")
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        nonces = iter(range(100))

        async def call(
            method: str, path: str, body: dict[str, Any] | None = None
        ) -> tuple[int, Any]:
            ticket = daemon.ticket(nonce=f"k{next(nonces)}")
            status, reply, _ = await daemon.call(method, path, ticket=ticket, body=body)
            return status, reply

        async def stop(room: str) -> None:
            assert (await call("DELETE", f"/v1/rooms/{room}"))[0] == 204
            async with asyncio.timeout(10):
                while room in [
                    item["room"] for item in (await call("GET", "/v1/rooms"))[1]["rooms"]
                ]:
                    await asyncio.sleep(0.05)

        for room in ("r_kept1", "r_kept2"):
            assert (await call("POST", f"/v1/sessions/{room}/resume"))[0] == 201
        one = {"preset": "ollama", "model": "qwen3:4b"}
        two = {"preset": "ollama", "model": "llama3.2:1b"}
        assert (await call("PUT", "/v1/rooms/r_kept1/agent", {"agent": one}))[0] == 200
        assert (await call("PUT", "/v1/rooms/r_kept2/agent", {"agent": two}))[0] == 200

        await stop("r_kept1")
        status, room = await call("POST", "/v1/sessions/r_kept1/resume")
        assert (status, room["agent"]) == (201, "Ollama (local) · qwen3:4b")
        # A new session still starts with the agent picked last, in any room.
        assert daemon.agent.current().model == "llama3.2:1b"
        saved = json.loads((state / "room_agents.json").read_text())
        assert saved["r_kept1"] == {
            "preset": "ollama",
            "model": "qwen3:4b",
            "baseUrl": "",
            "contextWindow": "",
        }

        # A room whose agent cannot run any more comes back with this computer's agent.
        await stop("r_kept2")
        saved["r_kept2"] = {"preset": "anthropic"}
        (state / "room_agents.json").write_text(json.dumps(saved))
        status, room = await call("POST", "/v1/sessions/r_kept2/resume")
        assert (status, room["agent"]) == (201, "Ollama (local) · llama3.2:1b")
        # And so does one whose agent the host refuses at start.
        await stop("r_kept2")
        saved["r_kept2"] = {"preset": "codex_cli", "model": "refuse"}
        (state / "room_agents.json").write_text(json.dumps(saved))
        status, room = await call("POST", "/v1/sessions/r_kept2/resume")
        assert (status, room["agent"]) == (201, "Ollama (local) · llama3.2:1b")

        # Deleting a session forgets its agent.
        await stop("r_kept1")
        assert (await daemon.local("DELETE", "/v1/sessions/r_kept1"))[0] == 204
        assert "r_kept1" not in json.loads((state / "room_agents.json").read_text())


async def test_a_saved_session_is_shared_by_continuing_it_in_a_channel(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    state = tmp_path / "state"
    await keep_session(state, "r_kept1", workspace=project, title="Login loop")
    shared = {"visibility": "shared", "channel": "ch_1"}
    async with running_daemon(tmp_path) as daemon:

        async def resume(nonce: str, body: dict[str, str]) -> tuple[int, Any]:
            ticket = daemon.ticket(nonce=nonce)
            path = "/v1/sessions/r_kept1/resume"
            status, reply, _ = await daemon.call("POST", path, ticket=ticket, body=body)
            return status, reply

        assert (await resume("a", {"channel": "ch_1"}))[0] == 400
        status, room = await resume("b", shared)
        assert status == 201, room
        arguments = daemon.host_arguments()[-1]
        assert arguments[arguments.index("--channel") + 1] == "ch_1"
        assert arguments[arguments.index("--title") + 1] == "Login loop"
        assert "--audience" not in arguments  # it keeps the audience it had
        # A host already running cannot be told to share: nothing is quietly ignored.
        status, reply = await resume("c", shared)
        assert (status, reply["error"]["code"]) == (409, "room_running")
        assert len(daemon.host_arguments()) == 1


async def test_a_saved_session_is_continued_with_an_audience_or_under_an_organization(
    tmp_path: Path,
) -> None:
    project = tmp_path / "project"
    project.mkdir()
    state = tmp_path / "state"
    await keep_session(state, "r_kept1", workspace=project, title="Login loop")
    await keep_session(state, "r_kept2", workspace=project, title="Signup")
    async with running_daemon(tmp_path) as daemon:
        _, status, _ = await daemon.call("GET", "/v1/status")
        assert status["continues"] is True

        async def resume(nonce: str, room: str, body: dict[str, str]) -> int:
            ticket = daemon.ticket(nonce=nonce)
            path = f"/v1/sessions/{room}/resume"
            code, _, _ = await daemon.call("POST", path, ticket=ticket, body=body)
            return code

        assert await resume("a", "r_kept1", {"audience": "hidden"}) == 400
        shared = {"visibility": "shared", "channel": "ch_1", "audience": "hidden"}
        assert await resume("b", "r_kept1", shared) == 201
        arguments = daemon.host_arguments()[-1]
        assert arguments[arguments.index("--audience") + 1] == "hidden"
        assert await resume("c", "r_kept2", {"organization": "org_1"}) == 201
        arguments = daemon.host_arguments()[-1]
        assert arguments[arguments.index("--organization") + 1] == "org_1"
        assert "--channel" not in arguments


async def test_sessions_and_rooms_name_their_project_to_start_another_in(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    state = tmp_path / "state"
    await keep_session(state, "r_kept1", workspace=project, title="Login loop")
    await keep_session(state, "r_kept2", workspace=project, title="Signup")
    await keep_session(state, "r_gone1", workspace=tmp_path / "deleted", title="Old")
    async with running_daemon(tmp_path) as daemon:
        _, listing, _ = await daemon.call("GET", "/v1/sessions", ticket=daemon.ticket(nonce="a"))
        by_room = {item["room"]: item for item in listing["sessions"]}
        # Two sessions in one folder are one project; a folder that is gone is none.
        named = by_room["r_kept1"]["project"]
        assert named["name"] == "project"
        assert by_room["r_kept2"]["project"] == named
        assert "project" not in by_room["r_gone1"]
        assert str(tmp_path) not in json.dumps(listing)
        # The same folder picked in the dialog is the same project.
        assert await picked(daemon, project, "b") == named["id"]

        status, room, _ = await daemon.call(
            "POST", "/v1/rooms", ticket=daemon.ticket(nonce="c"), body={"folder": named["id"]}
        )
        assert status == 201, room
        arguments = daemon.host_arguments()[-1]
        workspace = arguments[arguments.index("--workspace") + 1]
        assert await asyncio.to_thread(os.path.samefile, workspace, project)
        _, rooms, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket(nonce="d"))
        assert [item["project"] for item in rooms["rooms"]] == [named]


async def test_a_session_that_cannot_be_continued_says_why_and_starts_nothing(
    tmp_path: Path,
) -> None:
    state = tmp_path / "state"
    await keep_session(state, "r_gone1", workspace=tmp_path / "deleted")
    async with running_daemon(tmp_path) as daemon:
        cases = {
            "r_nothere": (404, "no_session"),
            "r_gone1": (409, "folder_missing"),
            "not-a-room": (400, "bad_session"),
        }
        for index, (room, (expected, code)) in enumerate(cases.items()):
            status, body, _ = await daemon.call(
                "POST", f"/v1/sessions/{room}/resume", ticket=daemon.ticket(nonce=f"n{index}")
            )
            assert (status, body["error"]["code"]) == (expected, code), room
        assert daemon.host_arguments() == []


async def test_a_v1_team_session_is_continued_as_a_room_of_its_own(tmp_path: Path) -> None:
    state = tmp_path / "state"
    await keep_session(state, "r_team01", workspace=tmp_path, team="t_1")
    async with running_daemon(tmp_path) as daemon:
        status, room, _ = await daemon.call(
            "POST", "/v1/sessions/r_team01/resume", ticket=daemon.ticket(nonce="a")
        )
        assert status == 201, room
        assert "--team-id" not in daemon.host_arguments()[-1]


@pytest.mark.parametrize(
    ("method", "path"), [("GET", "/v1/sessions"), ("POST", "/v1/sessions/r_kept1/resume")]
)
async def test_sessions_need_a_ticket(tmp_path: Path, method: str, path: str) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, _, _ = await daemon.call(method, path)
        assert status == 401


async def test_remote_access_is_off_and_only_a_yes_at_the_computer_widens_it(
    tmp_path: Path,
) -> None:
    async with running_daemon(tmp_path) as daemon:
        folder = await picked(daemon, tmp_path / "project", "pick")
        numbers = iter(range(100))

        async def call(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
            ticket = daemon.ticket(nonce=f"r{next(numbers)}")
            status, answer, _ = await daemon.call(method, path, body=body, ticket=ticket)
            return status, answer

        _, answer = await call("GET", "/v1/remote")
        assert (answer["enabled"], answer["devices"], answer["projects"]) == (False, [], [])
        status, answer = await call("POST", "/v1/remote/pair")
        assert (status, answer["error"]["code"]) == (409, "remote_off")
        for method, path, body in (
            ("PUT", "/v1/remote", {"enabled": True}),
            ("POST", "/v1/remote/projects", {"folder": folder}),
        ):
            status, answer = await call(method, path, body)
            assert (status, answer["error"]["code"]) == (403, "denied")
        _, answer = await call("GET", "/v1/remote")
        assert (answer["enabled"], answer["projects"]) == (False, [])

        daemon.confirm.answer = True
        assert (await call("PUT", "/v1/remote", {"enabled": True}))[0] == 204
        status, shared = await call("POST", "/v1/remote/projects", {"folder": folder})
        assert (status, shared["name"]) == (201, "project")
        # A page learns the folder's name, never where it is.
        assert "path" not in (await call("GET", "/v1/remote"))[1]["projects"][0]
        status, pairing = await call("POST", "/v1/remote/pair")
        assert status == 201
        assert {"machine", "key", "secret", "relay", "name", "expires_at"} <= set(pairing)

        # Narrowing it needs no question.
        asked = len(daemon.confirm.asked)
        assert (await call("DELETE", f"/v1/remote/projects/{shared['id']}"))[0] == 204
        assert (await call("PUT", "/v1/remote", {"enabled": False}))[0] == 204
        assert len(daemon.confirm.asked) == asked


async def test_the_remote_routes_need_a_ticket_too(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        for method, path in (
            ("GET", "/v1/remote"),
            ("PUT", "/v1/remote"),
            ("POST", "/v1/remote/projects"),
            ("POST", "/v1/remote/pair"),
            ("DELETE", "/v1/remote/devices/x"),
        ):
            status, answer, _ = await daemon.call(method, path)
            assert (status, answer["error"]["code"]) == (401, "no_ticket"), (method, path)
    assert daemon.confirm.asked == []


async def test_a_session_hosted_in_a_terminal_is_opened_rather_than_hosted_again(
    tmp_path: Path,
) -> None:
    async with running_daemon(tmp_path) as daemon:
        announce(
            tmp_path / "state",
            room="r_terminal1",
            host_link="wss://relay.example/r_terminal1?token=t",
            guest_link="wss://relay.example/r_terminal1?invite=i",
            workspace=tmp_path,
        )
        status, room, _ = await daemon.call(
            "POST", "/v1/sessions/r_terminal1/resume", ticket=daemon.ticket(nonce="a")
        )
        assert (status, room["host_link"], room["external"]) == (
            200,
            "wss://relay.example/r_terminal1?token=t",
            True,
        )
        _, listed, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket(nonce="b"))
        assert [item["room"] for item in listed["rooms"]] == ["r_terminal1"]
    assert daemon.host_arguments() == []


# --- chat bridges ------------------------------------------------------------------------------


async def test_every_bridge_call_needs_a_ticket(tmp_path: Path) -> None:
    calls: list[tuple[str, str, dict[str, Any] | None]] = [
        ("GET", "/v1/bridges", None),
        ("PUT", "/v1/bridges/telegram", {"values": {"token": "1:a"}}),
        ("DELETE", "/v1/bridges/telegram", None),
        ("POST", "/v1/bridges/telegram/test", {}),
        ("POST", "/v1/bridges/telegram/pairing", None),
        ("DELETE", "/v1/bridges/telegram/owners/7", None),
    ]
    async with running_daemon(tmp_path) as daemon:
        for method, path, body in calls:
            status, answer, _ = await daemon.call(method, path, body=body)
            assert (status, answer["error"]["code"]) == (401, "no_ticket"), (method, path)


async def test_a_token_goes_in_and_the_catalog_only_says_it_is_there(tmp_path: Path) -> None:
    secret = "123456:AAH-secret-token-value"
    async with running_daemon(tmp_path) as daemon:
        status, _, _ = await daemon.call(
            "PUT",
            "/v1/bridges/telegram",
            ticket=daemon.ticket(nonce="b1"),
            body={"values": {"token": secret}, "enabled": False},
        )
        assert status == 204
        status, catalog, _ = await daemon.call(
            "GET", "/v1/bridges", ticket=daemon.ticket(nonce="b2")
        )
        assert status == 200
        assert secret not in json.dumps(catalog)
        by_id = {entry["id"]: entry for entry in catalog["providers"]}
        assert set(by_id) >= {"telegram", "discord"}
        assert by_id["telegram"]["configured"] is True
        assert by_id["telegram"]["set"] == ["token"]
        assert by_id["discord"]["configured"] is False
        assert by_id["telegram"]["fields"][0]["secret"] is True


async def test_a_bad_bridge_request_is_refused_with_a_reason(tmp_path: Path) -> None:
    async with running_daemon(tmp_path) as daemon:
        status, answer, _ = await daemon.call(
            "PUT", "/v1/bridges/telegram", ticket=daemon.ticket(nonce="b3"), body={"values": {}}
        )
        assert (status, answer["error"]["code"]) == (400, "bad_bridge")
        status, answer, _ = await daemon.call(
            "PUT", "/v1/bridges/nowhere", ticket=daemon.ticket(nonce="b4"), body={"values": {}}
        )
        assert (status, answer["error"]["code"]) == (400, "bad_bridge")
        status, answer, _ = await daemon.call(
            "DELETE", "/v1/bridges/nowhere", ticket=daemon.ticket(nonce="b5")
        )
        assert (status, answer["error"]["code"]) == (404, "no_bridge")
