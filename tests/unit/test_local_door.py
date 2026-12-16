import json
from pathlib import Path

import httpx
import pytest
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route, WebSocketRoute
from starlette.testclient import TestClient
from starlette.websockets import WebSocket, WebSocketDisconnect

from plural.daemon.channel import (
    LOCAL,
    NONCE_HEADER,
    PROOF_PATH,
    Channel,
    Guarded,
    door_proof,
    is_local,
)
from plural.daemon.local import (
    DOOR_HEADER,
    _listen_behind_door,  # pyright: ignore[reportPrivateUsage]
)

SECRET = "s3cret-of-this-start"


async def whoami(request: Request) -> JSONResponse:
    return JSONResponse({"local": is_local(request.scope)})


async def talk(socket: WebSocket) -> None:
    await socket.accept()
    await socket.send_text("in")
    await socket.close()


def guarded() -> TestClient:
    app = Starlette(routes=[Route("/v1/me", whoami), WebSocketRoute("/v1/talk", talk)])
    return TestClient(Guarded(Channel(app, LOCAL), DOOR_HEADER, SECRET))


def test_a_request_with_the_secret_is_the_person_at_this_computer() -> None:
    answer = guarded().get("/v1/me", headers={DOOR_HEADER: SECRET})

    assert (answer.status_code, answer.json()) == (200, {"local": True})


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {DOOR_HEADER: ""},
        {DOOR_HEADER: "another"},
        {DOOR_HEADER: SECRET + "x"},
        {DOOR_HEADER: SECRET[:-1]},
        {"authorization": f"Bearer {SECRET}"},
    ],
)
def test_a_request_without_the_secret_reaches_nothing(headers: dict[str, str]) -> None:
    client = guarded()

    known = client.get("/v1/me", headers=headers)
    unknown = client.get("/v1/no-such-route", headers=headers)

    assert known.status_code == unknown.status_code == 401
    # The same answer for a route that exists and one that does not: nothing is given away.
    assert known.json() == unknown.json()
    assert known.json()["error"]["code"] == "no_secret"


def test_the_secret_given_twice_is_refused() -> None:
    request = httpx.Request("GET", "http://testserver/v1/me")
    headers = [(DOOR_HEADER, SECRET), (DOOR_HEADER, "another")]

    answer = guarded().get(str(request.url), headers=httpx.Headers(headers))

    assert answer.status_code == 401


def test_a_socket_without_the_secret_is_closed_and_with_it_is_let_in() -> None:
    client = guarded()

    with pytest.raises(WebSocketDisconnect) as closed, client.websocket_connect("/v1/talk"):
        pass
    assert closed.value.code == 4401
    with client.websocket_connect("/v1/talk", headers={DOOR_HEADER: SECRET}) as socket:
        assert socket.receive_text() == "in"


def test_the_door_file_names_the_port_that_listens_and_a_fresh_secret(tmp_path: Path) -> None:
    path = tmp_path / "state" / "daemon.sock"

    first = _listen_behind_door(path)
    written = json.loads(path.read_text())
    first.sock.close()
    second = _listen_behind_door(path)

    assert written == {"port": written["port"], "secret": first.secret}
    assert isinstance(written["port"], int)
    assert written["port"] > 0
    assert first.secret is not None
    assert len(first.secret) >= 32
    # A daemon that starts again makes another secret: the old one opens nothing.
    assert second.secret != first.secret
    assert json.loads(path.read_text())["secret"] == second.secret
    assert [item.name for item in path.parent.iterdir()] == ["daemon.sock"]
    second.sock.close()


def test_the_door_listens_on_this_computer_only(tmp_path: Path) -> None:
    door = _listen_behind_door(tmp_path / "daemon.sock")

    assert door.sock.getsockname()[0] == "127.0.0.1"
    door.sock.close()


NONCE = "n" * 32


def test_the_daemon_proves_it_holds_the_secret_to_an_app_that_has_sent_nothing_yet() -> None:
    answer = guarded().get(PROOF_PATH, headers={NONCE_HEADER: NONCE})

    assert answer.status_code == 200
    assert answer.text == door_proof(SECRET, NONCE.encode())
    # The app takes an answer of this size only, so the size has to be said.
    assert answer.headers["content-length"] == str(len(answer.text))
    # What a program with another secret would say is something else.
    assert answer.text != door_proof("another", NONCE.encode())
    assert SECRET not in answer.text


def test_the_proof_of_one_number_says_nothing_about_another() -> None:
    client = guarded()

    first = client.get(PROOF_PATH, headers={NONCE_HEADER: NONCE}).text
    second = client.get(PROOF_PATH, headers={NONCE_HEADER: "m" * 32}).text

    assert first != second


@pytest.mark.parametrize(
    "headers",
    [{}, {NONCE_HEADER: "short"}, {NONCE_HEADER: "has spaces " * 4}, {NONCE_HEADER: "x" * 200}],
)
def test_a_proof_is_given_only_for_a_number_of_the_right_shape(headers: dict[str, str]) -> None:
    answer = guarded().get(PROOF_PATH, headers=headers)

    assert (answer.status_code, answer.text) == (400, "")


def test_the_proof_is_not_a_way_into_the_app() -> None:
    client = guarded()

    posted = client.post(PROOF_PATH, headers={NONCE_HEADER: NONCE})
    beside = client.get(PROOF_PATH + "/../v1/me", headers={NONCE_HEADER: NONCE})

    assert posted.status_code == 400
    assert beside.status_code == 401
