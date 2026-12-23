"""A computer whose own clock is wrong by minutes, as on a Linux without time sync: the hub signs
and refuses by its clock, so everything between the two goes by that one."""

import asyncio
import json
import threading
from datetime import UTC, datetime, timedelta, tzinfo
from email.utils import format_datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest
from tests.integration.test_daemon import running_daemon, sign
from tests.integration.test_hub_host import ROOM, serving, sign_in
from tests.integration.test_hub_join import URL, sharing

from plural.host.account import AccountStore
from plural.host.hub import HubClient
from plural.protocol.hub import RoomPassClaims
from plural.protocol.ticket import TicketClaims
from plural.security import service_time
from plural.security.accounts_key import AccountsKey
from plural.security.tokens import b64decode

# What a person's Linux computer was off by, and the same the other way.
OFF = [timedelta(seconds=525), timedelta(seconds=-525)]
ORGS = "/v1/hub/orgs"


@pytest.mark.parametrize("ahead", OFF)
async def test_its_organizations_open(tmp_path: Path, ahead: timedelta) -> None:
    with serving(ahead=ahead) as hub:
        async with running_daemon(tmp_path, local_socket=True) as daemon:
            AccountStore(tmp_path / "state").clear()  # the daemon came linked elsewhere
            sign_in(tmp_path / "state", hub.url)
            status, made = await daemon.local("POST", ORGS, {"name": "Beta"})
            assert status == 200, made
            status, page = await daemon.local("GET", ORGS)
            names = [view["organization"]["name"] for view in page["items"]]
            assert (status, names) == (200, ["Acme", "Beta"])
            # The refusal of the first request told the time: it was made again, and only that one.
            assert hub.seen == [("POST", "/v1/orgs"), ("POST", "/v1/orgs"), ("GET", "/v1/orgs")]

            hub.ahead = timedelta(0)  # someone set the computer's clock right meanwhile
            assert (await daemon.local("GET", ORGS))[0] == 200
            assert (await daemon.local("GET", ORGS))[0] == 200
            assert len(hub.seen) == 6, "one more refusal, then none"


async def test_a_refusal_that_is_not_about_the_time_is_final(tmp_path: Path) -> None:
    with serving(ahead=OFF[0]) as hub:
        async with running_daemon(tmp_path, local_socket=True) as daemon:
            state = tmp_path / "state"
            AccountStore(state).clear()
            sign_in(state, hub.url)
            assert (await daemon.local("GET", ORGS))[0] == 200
            hub.seen.clear()
            (state / "host_key").unlink()  # another key than the certificate names
            status, refused = await daemon.local("GET", ORGS)
            assert (status, refused["error"]["code"]) == (401, "signed_out")
            assert hub.seen == [("GET", "/v1/orgs")]


@pytest.mark.parametrize("ahead", OFF)
async def test_a_member_enters_its_shared_room(tmp_path: Path, ahead: timedelta) -> None:
    async with sharing(tmp_path, ahead) as shared:
        assert shared.hub.rooms()[0]["url"] == URL
        sign_in(tmp_path / "guest", shared.hub.url, "a_mem")
        guest = HubClient(AccountStore(tmp_path / "guest"))
        given = await guest.room_pass(shared.hub.channel, ROOM)
        proof = guest.join_proof(given.room_pass, URL, ROOM)
        claims = RoomPassClaims.model_validate_json(b64decode(given.room_pass.split(".")[0]))
        assert proof.ts == int(claims.iat.timestamp()), "the host checks it by the hub's clock"
        _, error = await shared.join(proof)
        assert error is None, error


@pytest.mark.parametrize("ahead", OFF)
async def test_a_web_page_reaches_its_daemon(tmp_path: Path, ahead: timedelta) -> None:
    with serving(ahead=ahead) as hub:

        def ticket(nonce: str, lasts: int = 60) -> str:
            now = hub.now()
            claims = TicketClaims(
                account="a_me", nonce=nonce, iat=now, exp=now + timedelta(seconds=lasts)
            )
            return sign(hub.app.state.hub.key, claims)

        key = AccountsKey(hub.url, retry_s=0.05)
        async with running_daemon(tmp_path, key=key) as daemon:
            assert (await daemon.call("GET", "/v1/account", ticket=ticket("one")))[0] == 200
            status, body, _ = await daemon.call("GET", "/v1/account", ticket=ticket("old", -1))
            assert (status, body["error"]["reason"]) == (401, "expired")


async def test_its_daemon_notices_that_the_clock_was_set_right(tmp_path: Path) -> None:
    with serving(ahead=OFF[0]) as hub:
        key = AccountsKey(hub.url, retry_s=0.05)
        async with running_daemon(tmp_path, key=key) as daemon:
            hub.ahead = timedelta(0)

            async def asked(nonce: int) -> int:
                now = hub.now()
                claims = TicketClaims(
                    account="a_me", nonce=f"n{nonce}", iat=now, exp=now + timedelta(seconds=60)
                )
                ticket = sign(hub.app.state.hub.key, claims)
                return (await daemon.call("GET", "/v1/account", ticket=ticket))[0]

            async with asyncio.timeout(10):
                attempts = 0
                while await asked(attempts) != 200:
                    attempts += 1
            assert attempts > 0, "by the difference it knew, the first ticket had run out"


class Accounts(BaseHTTPRequestHandler):
    """Renews a certificate as the accounts service does: for a proof made within a minute."""

    ahead = timedelta(0)
    asked = 0

    def date_time_string(self, timestamp: float | None = None) -> str:
        return super().date_time_string((datetime.now(UTC) + self.ahead).timestamp())

    def do_POST(self) -> None:
        type(self).asked += 1
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        now = datetime.now(UTC) + self.ahead
        if abs(now.timestamp() - body["ts"]) > 60:
            self.answer(400, {"error": {"code": "bad_clock", "message": "the clock is off"}})
            return
        until = (now + timedelta(days=30)).isoformat()
        self.answer(200, {"certificate": "fresh.one", "email": "a@b.c", "expires_at": until})

    def answer(self, status: int, body: object) -> None:
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, format: str, *args: object) -> None:
        return


@pytest.mark.parametrize("ahead", OFF)
async def test_its_sign_in_is_renewed(tmp_path: Path, ahead: timedelta) -> None:
    class Service(Accounts):
        pass

    Service.ahead = ahead
    with HTTPServer(("127.0.0.1", 0), Service) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            store = AccountStore(tmp_path)
            sign_in(tmp_path, f"http://127.0.0.1:{server.server_address[1]}")
            held = store.load()
            assert held is not None
            store.save(held.model_copy(update={"expires_at": datetime.now(UTC)}))
            assert await store.certificate() == "fresh.one"
            assert Service.asked == 2
        finally:
            server.shutdown()
            thread.join(timeout=10)


def test_setting_the_computers_clock_right_does_not_move_the_services_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Wrong(datetime):
        off = OFF[0]

        @classmethod
        def now(cls, tz: tzinfo | None = None) -> datetime:
            return datetime.now(tz) - cls.off

    monkeypatch.setattr(service_time, "datetime", Wrong)
    service = "https://accounts.example"
    service_time.heard(service, format_datetime(datetime.now(UTC)))
    for off in (OFF[0], timedelta(0), OFF[1]):
        Wrong.off = off
        assert abs(service_time.service_now(service) - datetime.now(UTC)) < timedelta(seconds=5)
        assert abs(service_time.ahead(service) - off) < timedelta(seconds=5)


@pytest.mark.parametrize("date", [None, "", "yesterday", "Wed, 24 Dec 2026 10:00:00 -0000"])
def test_an_answer_without_a_time_changes_nothing(date: str | None) -> None:
    service_time.heard("https://accounts.example", date)
    assert abs(service_time.ahead("https://accounts.example")) < timedelta(seconds=1)
