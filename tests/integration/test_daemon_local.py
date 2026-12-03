"""The socket only the person at this computer can open (ADR 0022), next to the loopback port."""

import asyncio
import getpass
import stat
from pathlib import Path

from tests.integration.test_daemon import running_daemon


async def test_the_person_at_the_computer_needs_no_ticket(tmp_path: Path) -> None:
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        assert await daemon.local("GET", "/v1/rooms") == (200, {"rooms": []})
        assert await daemon.local("GET", "/v1/sessions") == (200, {"sessions": []})
        status, settings = await daemon.local("GET", "/v1/settings")
        assert status == 200
        assert "relay" in settings
        assert await daemon.local("GET", "/v1/account") == (200, {"email": "alia@example.com"})


async def test_the_web_port_does_not_become_the_socket_by_asking(tmp_path: Path) -> None:
    claims: list[dict[str, str]] = [{}, {"X-Plural-Channel": "local"}, {"plural.channel": "local"}]
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        for headers in claims:
            # A web page's request, as before: no ticket, no way in.
            status, body, _ = await daemon.call("GET", "/v1/rooms", headers=headers)
            assert (status, body["error"]["code"]) == (401, "no_ticket")
            status, body, _ = await daemon.call("GET", "/v1/rooms", origin=None, headers=headers)
            assert (status, body["error"]["code"]) == (403, "no_origin")


async def test_the_socket_is_private_to_the_user(tmp_path: Path) -> None:
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        assert daemon.socket is not None
        assert stat.S_ISSOCK(daemon.socket.stat().st_mode)
        assert stat.S_IMODE(daemon.socket.stat().st_mode) == 0o600
        assert stat.S_IMODE(daemon.socket.parent.stat().st_mode) & 0o077 == 0


async def test_stopping_the_daemon_removes_the_socket(tmp_path: Path) -> None:
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        assert daemon.socket is not None
        socket_file = daemon.socket
        assert socket_file.exists()
    assert not socket_file.exists()


async def test_a_computer_that_is_not_linked_serves_its_own_apps_only(tmp_path: Path) -> None:
    async with running_daemon(tmp_path, linked=False, local_socket=True) as daemon:
        assert await daemon.local("GET", "/v1/rooms") == (200, {"rooms": []})
        assert await daemon.local("GET", "/v1/account") == (200, {"email": None})
        status, body, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket())
        assert (status, body["error"]["code"]) == (409, "not_linked")
        # What needs an account still does, on the socket too.
        status, body = await daemon.local("GET", "/v1/remote")
        assert (status, body["error"]["code"]) == (409, "not_linked")


async def test_a_room_started_on_the_socket_carries_the_persons_name(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        daemon.picker.answer = project
        status, picked = await daemon.local("POST", "/v1/folders/pick")
        assert status == 200
        status, room = await daemon.local(
            "POST", "/v1/rooms", {"folder": picked["folder"], "title": "Spike"}
        )
        assert status == 201, room
        async with asyncio.timeout(10):
            while not daemon.host_arguments():
                await asyncio.sleep(0.02)
        (arguments,) = daemon.host_arguments()
        assert arguments[arguments.index("--name") + 1] == "alia"
        status, _ = await daemon.local("DELETE", f"/v1/rooms/{room['room']}")
        assert status == 204


async def test_a_room_started_without_an_account_is_named_for_the_computer_user(
    tmp_path: Path,
) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path, linked=False, local_socket=True) as daemon:
        daemon.picker.answer = project
        _, picked = await daemon.local("POST", "/v1/folders/pick")
        status, room = await daemon.local("POST", "/v1/rooms", {"folder": picked["folder"]})
        assert status == 201, room
        async with asyncio.timeout(10):
            while not daemon.host_arguments():
                await asyncio.sleep(0.02)
        (arguments,) = daemon.host_arguments()
        assert arguments[arguments.index("--name") + 1] == getpass.getuser()[:40]
        await daemon.local("DELETE", f"/v1/rooms/{room['room']}")
