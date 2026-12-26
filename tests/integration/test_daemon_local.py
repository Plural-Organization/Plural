"""The socket only the person at this computer can open (ADR 0022), next to the loopback port."""

import asyncio
import getpass
import json
import os
import stat
import subprocess
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from tests.integration.test_daemon import WEB, keep_session, running_daemon
from tests.integration.test_hub_host import ROOM, serving, sign_in
from tests.system_env import unix_only

from plural.host.account import AccountStore
from plural.host.hub import HubClient
from plural.protocol.hub import RoomStatus, SharedRoomPublish
from plural.security.identity import Identity
from plural.security.tokens import b64decode
from plural.storage.session_lock import SessionLock
from plural.storage.sessions import session_path


async def test_the_person_at_the_computer_needs_no_ticket(tmp_path: Path) -> None:
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        assert await daemon.local("GET", "/v1/rooms") == (200, {"rooms": []})
        assert await daemon.local("GET", "/v1/sessions") == (200, {"sessions": []})
        assert await daemon.local("GET", "/v1/account") == (200, {"email": "alia@example.com"})


async def test_a_clone_asked_on_the_socket_names_its_path(tmp_path: Path) -> None:
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        status, body = await daemon.local("POST", "/v1/github/clone", {"repo": "octo/app"})
        assert status == 200, body
        assert body["path"] == str((tmp_path / "Plural" / "app").resolve())


async def test_the_web_port_does_not_become_the_socket_by_asking(tmp_path: Path) -> None:
    claims: list[dict[str, str]] = [{}, {"X-Plural-Channel": "local"}, {"plural.channel": "local"}]
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        for headers in claims:
            # A web page's request, as before: no ticket, no way in.
            status, body, _ = await daemon.call("GET", "/v1/rooms", headers=headers)
            assert (status, body["error"]["code"]) == (401, "no_ticket")
            status, body, _ = await daemon.call("GET", "/v1/rooms", origin=None, headers=headers)
            assert (status, body["error"]["code"]) == (403, "no_origin")


@unix_only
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


async def test_the_app_names_a_folder_it_chose_itself_and_gets_an_id(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        status, first = await daemon.local("POST", "/v1/folders", {"path": str(project)})
        assert (status, first["name"]) == (200, "project")
        assert first["path"] == str(project.resolve())
        # The same folder is the same id, as when it is picked in the daemon's dialog.
        assert await daemon.local("POST", "/v1/folders", {"path": str(project)}) == (200, first)
        status, room = await daemon.local("POST", "/v1/rooms", {"folder": first["folder"]})
        assert status == 201, room
        await daemon.local("DELETE", f"/v1/rooms/{room['room']}")


async def test_a_path_that_is_not_a_folder_here_is_refused(tmp_path: Path) -> None:
    (tmp_path / "file").write_text("x")
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        for path in ("project", "~/project", str(tmp_path / "file"), str(tmp_path / "missing")):
            status, body = await daemon.local("POST", "/v1/folders", {"path": path})
            assert (status, body["error"]["code"]) == (400, "bad_folder"), path
        status, body = await daemon.local("POST", "/v1/folders", {})
        assert (status, body["error"]["code"]) == (400, "bad_request")


async def test_a_page_never_names_a_folder_by_its_path(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        # Not even with a good ticket: the path of a folder is for the apps on this computer.
        status, body, _ = await daemon.call(
            "POST", "/v1/folders", ticket=daemon.ticket(), body={"path": str(project)}
        )
        assert (status, body["error"]["code"]) == (403, "local_only")


async def test_the_app_deletes_a_saved_session_and_the_page_cannot(tmp_path: Path) -> None:
    state = tmp_path / "state"
    await keep_session(state, "r_kept1", workspace=None)
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        status, body, _ = await daemon.call(
            "DELETE", "/v1/sessions/r_kept1", ticket=daemon.ticket(nonce="a")
        )
        assert (status, body["error"]["code"]) == (403, "local_only")
        assert session_path(state, "r_kept1").exists()

        assert await daemon.local("DELETE", "/v1/sessions/r_kept1") == (204, {})
        assert not session_path(state, "r_kept1").exists()
        _, listing = await daemon.local("GET", "/v1/sessions")
        assert listing == {"sessions": []}
        # Deleting what is already gone is not a failure: a session with no prompt has no history.
        assert await daemon.local("DELETE", "/v1/sessions/r_kept1") == (204, {})
        status, body = await daemon.local("DELETE", "/v1/sessions/not-a-session")
        assert (status, body["error"]["code"]) == (400, "bad_session")


async def test_a_session_a_host_still_serves_is_not_deleted(tmp_path: Path) -> None:
    state = tmp_path / "state"
    await keep_session(state, "r_kept1", workspace=None)
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        # A host in a terminal holds the session's lock.
        lock = SessionLock.take(session_path(state, "r_kept1"))
        try:
            status, body = await daemon.local("DELETE", "/v1/sessions/r_kept1")
            assert (status, body["error"]["code"]) == (409, "session_busy")
            assert session_path(state, "r_kept1").exists()
        finally:
            lock.release()


async def test_the_app_sees_where_a_session_worked_and_a_page_does_not(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    state = tmp_path / "state"
    await keep_session(state, "r_kept1", workspace=project, title="Login loop")
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        _, here = await daemon.local("GET", "/v1/sessions")
        (row,) = here["sessions"]
        assert row["workspace"] == str(project)
        assert row["project"]["path"] == str(project.resolve())
        assert {"host_name", "created_at", "forked_from", "forked_before"} <= row.keys()

        _, web, _ = await daemon.call("GET", "/v1/sessions", ticket=daemon.ticket(nonce="a"))
        (shown,) = web["sessions"]
        assert not {"workspace", "host_name", "created_at", "forked_from"} & shown.keys()
        assert "path" not in shown["project"]
        assert str(tmp_path) not in json.dumps(web)


async def test_a_running_room_names_its_folder_to_the_app_alone(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        daemon.picker.answer = project
        _, picked = await daemon.local("POST", "/v1/folders/pick")
        status, started = await daemon.local("POST", "/v1/rooms", {"folder": picked["folder"]})
        assert status == 201, started
        _, here = await daemon.local("GET", "/v1/rooms")
        assert here["rooms"][0]["project"]["path"] == str(project.resolve())
        _, web, _ = await daemon.call("GET", "/v1/rooms", ticket=daemon.ticket(nonce="a"))
        assert "path" not in web["rooms"][0]["project"]
        assert str(tmp_path) not in json.dumps(web)
        await daemon.local("DELETE", f"/v1/rooms/{started['room']}")


async def test_a_room_that_stays_on_this_computer_is_for_the_apps_here_alone(
    tmp_path: Path,
) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        daemon.picker.answer = project
        _, picked = await daemon.local("POST", "/v1/folders/pick")
        # A page never asks for one, not even with a good ticket.
        status, body, _ = await daemon.call(
            "POST",
            "/v1/rooms",
            ticket=daemon.ticket(),
            body={"folder": picked["folder"], "local": True},
        )
        assert (status, body["error"]["code"]) == (403, "local_only")
        assert daemon.host_arguments() == []
        status, room = await daemon.local(
            "POST", "/v1/rooms", {"folder": picked["folder"], "local": True}
        )
        assert status == 201, room
        async with asyncio.timeout(10):
            while not daemon.host_arguments():
                await asyncio.sleep(0.02)
        (arguments,) = daemon.host_arguments()
        assert "--local" in arguments
        # Each such room listens on a port of its own.
        assert int(arguments[arguments.index("--port") + 1]) > 0
        assert "--relay" not in arguments
        # Nor can a page open it to other computers later; an app here can.
        relay = f"/v1/rooms/{room['room']}/relay"
        status, body, _ = await daemon.call("PUT", relay, ticket=daemon.ticket(nonce="r"))
        assert (status, body["error"]["code"]) == (403, "local_only")
        status, opened = await daemon.local("PUT", relay)
        assert (status, opened["host_link"]) == (200, "wss://relay.example/r_x?token=t")
        await daemon.local("DELETE", f"/v1/rooms/{room['room']}")


async def test_a_folder_named_through_a_symlink_has_one_path_everywhere(tmp_path: Path) -> None:
    real = tmp_path / "real"
    real.mkdir()
    link = tmp_path / "link"
    link.symlink_to(real)
    state = tmp_path / "state"
    await keep_session(state, "r_kept1", workspace=link, title="Through a link")
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        _, here = await daemon.local("GET", "/v1/sessions")
        (row,) = here["sessions"]
        _, picked = await daemon.local("POST", "/v1/folders", {"path": str(link)})
        # The session says where it was recorded; the project and a named folder give the real path.
        assert row["workspace"] == str(link)
        assert row["project"]["path"] == picked["path"] == str(real.resolve())
        assert row["project"]["id"] == picked["folder"]


async def test_the_app_runs_an_organization_through_its_computers_account(
    tmp_path: Path,
) -> None:
    with serving() as hub:
        async with running_daemon(tmp_path, local_socket=True) as daemon:
            AccountStore(tmp_path / "state").clear()  # the daemon came linked elsewhere
            sign_in(tmp_path / "state", hub.url)
            once = {"Idempotency-Key": "create-once"}
            status, made = await daemon.local(
                "POST", "/v1/hub/orgs", {"name": "Beta"}, headers=once
            )
            assert status == 200, made
            org = made["organization"]["id"]
            _, again = await daemon.local("POST", "/v1/hub/orgs", {"name": "Beta"}, headers=once)
            assert again["organization"]["id"] == org

            # The query goes along, and the hub's proof still holds: it covers the path alone.
            status, page = await daemon.local("GET", "/v1/hub/orgs?cursor=0")
            assert (status, [view["organization"]["id"] for view in page["items"]]) == (200, [org])

            channels = f"/v1/hub/orgs/{org}/channels"
            _, channel = await daemon.local("POST", channels, {"name": "backend"})
            _, renamed = await daemon.local("PATCH", f"{channels}/{channel['id']}", {"name": "api"})
            assert renamed["name"] == "api"
            _, invite = await daemon.local("POST", f"/v1/hub/orgs/{org}/invites", {})
            status, preview = await daemon.local("GET", f"/v1/hub/invites/{invite['code']}")
            assert (status, preview["name"], preview["member"]) == (200, "Beta", True), preview
            revoke = f"/v1/hub/orgs/{org}/invites/{invite['id']}"
            assert await daemon.local("DELETE", revoke) == (204, {})
            status, refused = await daemon.local(
                "POST", f"/v1/hub/invites/{invite['code']}/accept", {"name": "Me"}
            )
            assert (status, refused["error"]["code"]) == (404, "invalid_invite")

            # Chat goes through, and the event stream carries its query.
            said = f"/v1/hub/channels/{channel['id']}/messages"
            status, message = await daemon.local("POST", said, {"body": "hi"})
            assert (status, message["body"]) == (200, "hi"), message
            for n in range(50):
                await daemon.local("POST", said, {"body": f"m{n}"})
            _, newest = await daemon.local("GET", said)
            status, older = await daemon.local("GET", f"{said}?before={newest['before']}")
            assert status == 200, older
            assert [item["body"] for item in older["items"]] == ["hi"]
            events = f"/v1/hub/orgs/{org}/events?after=0&wait=0"
            status, page = await daemon.local("GET", events)
            assert status == 200, page
            said_ids = [
                item["message"]["id"] for item in page["items"] if item["kind"] == "message"
            ]
            assert said_ids[0] == message["id"], page
            status, refused = await daemon.local("GET", f"/v1/hub/orgs/{org}/events?x=1")
            assert (status, refused["error"]["code"]) == (400, "bad_request")

            # Context goes through, with a status to list and the words to look for.
            context = f"/v1/hub/channels/{channel['id']}/context"
            note = {"title": "Auth", "body": "Tokens expire in a day."}
            status, entry = await daemon.local("POST", context, note)
            assert (status, entry["title"]) == (200, "Auth"), entry
            status, page = await daemon.local("GET", f"{context}?status=active")
            assert [item["id"] for item in page["items"]] == [entry["id"]], page
            found = f"/v1/hub/orgs/{org}/context/search?q=%D1%82%D0%BE%D0%BA%D0%B5%D0%BD%20tokens"
            status, page = await daemon.local("GET", f"{found}&channel={channel['id']}")
            assert [hit["entry"]["id"] for hit in page["items"]] == [entry["id"]], page
            status, refused = await daemon.local("GET", f"{context}?status=deleted")
            assert (status, refused["error"]["code"]) == (400, "bad_request")

            # Tasks go through, one list at a time.
            tasks = f"/v1/hub/channels/{channel['id']}/tasks"
            once = {"Idempotency-Key": "add-one-task"}
            status, task = await daemon.local("POST", tasks, {"title": "Mail"}, headers=once)
            assert (status, task["title"]) == (200, "Mail"), task
            status, page = await daemon.local("GET", f"{tasks}?list=later&mine=1&limit=5")
            assert [item["id"] for item in page["items"]] == [task["id"]], page
            assert (await daemon.local("GET", f"{tasks}?list=all"))[0] == 400

            billing = f"/v1/hub/orgs/{org}/billing"
            status, plan = await daemon.local("GET", billing)
            assert (status, plan["available"]) == (200, False)
            for page, body in (("checkout", {"interval": "month"}), ("portal", {})):
                status, refused = await daemon.local("POST", f"{billing}/{page}", body)
                assert (status, refused["error"]["code"]) == (503, "billing_off")

            # Only what a person does in the app: nothing else, however it is spelled.
            for method, path in (
                ("GET", "/v1/hub/entitlement/key"),
                ("GET", "/v1/hub/orgs/%2E%2E/members"),
                ("POST", f"/v1/hub/channels/{channel['id']}/rooms/{ROOM}/access"),
            ):
                status, refused = await daemon.local(method, path, {})
                assert (status, refused["error"]["code"]) == (400, "bad_request"), path
            status, refused = await daemon.local("POST", "/v1/hub/orgs", None)
            assert status == 422, refused  # an empty body is the hub's to refuse

            status, body, _ = await daemon.call(
                "GET", "/v1/hub/orgs", origin=WEB, ticket=daemon.ticket()
            )
            assert (status, body["error"]["code"]) == (403, "local_only")


async def test_the_app_gets_a_room_pass_through_its_computers_account(tmp_path: Path) -> None:
    with serving(relays=("wss://relay.test",)) as hub:
        url = f"wss://relay.test/{ROOM}"
        path = f"/v1/hub/channels/{hub.channel}/rooms/{ROOM}/pass"
        device = Identity(Ed25519PrivateKey.generate()).public_b64
        async with running_daemon(tmp_path, local_socket=True) as daemon:
            AccountStore(tmp_path / "state").clear()  # the daemon came linked elsewhere
            sign_in(tmp_path / "state", hub.url)
            computer = HubClient(AccountStore(tmp_path / "state"))
            publication = SharedRoomPublish(
                host_machine=computer.machine, status=RoomStatus.IDLE, url=url
            )
            await computer.request("PUT", f"/v1/channels/{hub.channel}/rooms/{ROOM}", publication)
            status, given = await daemon.local("POST", path, {"key": device})
            assert status == 200, given
            assert given["url"] == url
            claims = json.loads(b64decode(given["room_pass"].split(".")[0]))
            assert (claims["holder"], claims["room"]) == (device, ROOM)

            status, refused = await daemon.local(
                "POST", f"/v1/hub/channels/{hub.channel}/rooms/r_missing/pass", {"key": device}
            )
            assert (status, refused["error"]["code"]) == (404, "not_found")
            status, refused = await daemon.local(
                "POST", f"/v1/hub/channels/ch_1%3Fx/rooms/{ROOM}/pass", {"key": device}
            )
            assert (status, refused["error"]["code"]) == (400, "bad_request")
            status, refused = await daemon.local("POST", path, {"key": "short"})
            assert (status, refused["error"]["code"]) == (422, "invalid_body")  # the hub's own

            # Not for a web page, whatever ticket it has.
            status, body, _ = await daemon.call(
                "POST", path, origin=WEB, ticket=daemon.ticket(), body={"key": device}
            )
            assert (status, body["error"]["code"]) == (403, "local_only")


async def test_a_file_named_from_a_folder_below_opens_or_says_which_ones_it_could_be(
    tmp_path: Path,
) -> None:
    state, project = tmp_path / "state", tmp_path / "market"
    for name in ("cart-api", "group-api"):
        (project / name).mkdir(parents=True)
        (project / name / "go.mod").write_text(name)
    (project / "cart-api" / "basket.go").write_text("package cart\n")
    await keep_session(state, "r_kept1", workspace=project)
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        status, one = await daemon.local("GET", "/v1/sessions/r_kept1/file?path=basket.go")
        assert (status, one["path"]) == (200, "cart-api/basket.go")
        status, several = await daemon.local("GET", "/v1/sessions/r_kept1/file?path=go.mod")
        assert (status, several["error"]["code"]) == (409, "several_files")
        assert sorted(several["error"]["matches"]) == ["cart-api/go.mod", "group-api/go.mod"]
        (project / ".env").write_text("SECRET=1\n")
        status, refused = await daemon.local("GET", "/v1/sessions/r_kept1/file?path=.env")
        assert (status, refused["error"]["code"]) == (403, "protected")


async def test_the_app_changes_a_file_of_a_session_and_a_web_page_cannot(tmp_path: Path) -> None:
    state, project = tmp_path / "state", tmp_path / "market"
    project.mkdir()
    (project / "basket.go").write_text("package cart\n")
    await keep_session(state, "r_kept1", workspace=project)
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        path = "/v1/sessions/r_kept1/file"
        _, shown = await daemon.local("GET", f"{path}?path=basket.go")
        change = {"path": shown["path"], "text": "package basket\n", "version": shown["version"]}
        status, saved = await daemon.local("PUT", path, change)
        assert status == 200
        assert (project / "basket.go").read_text() == "package basket\n"
        _, again = await daemon.local("GET", f"{path}?path=basket.go")
        assert again["version"] == saved["version"]
        # The version it was opened at is gone: a second save from it would undo the first.
        status, refused = await daemon.local("PUT", path, change)
        assert (status, refused["error"]["code"]) == (409, "file_changed")
        status, body, _ = await daemon.call(
            "PUT", path, origin=WEB, ticket=daemon.ticket(), body=change
        )
        assert (status, body["error"]["code"]) == (403, "local_only")


async def test_the_app_starts_a_room_off_the_relay_until_it_is_opened(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        daemon.picker.answer = project
        _, picked = await daemon.local("POST", "/v1/folders/pick")
        status, _ = await daemon.local(
            "POST", "/v1/rooms", {"folder": picked["folder"], "relay_on_request": True}
        )
        assert status == 201
        await keep_session(tmp_path / "state", "r_saved001", workspace=project)
        status, _ = await daemon.local(
            "POST", "/v1/sessions/r_saved001/resume", {"relay_on_request": True}
        )
        assert status == 201
        # A client that does not ask for it gets a room on the relay.
        assert (await daemon.local("POST", "/v1/rooms", {"folder": picked["folder"]}))[0] == 201
        asked = ["--relay-on-request" in arguments for arguments in daemon.host_arguments()]
        assert asked == [True, True, False]
        assert not any("--local" in arguments for arguments in daemon.host_arguments())


async def test_a_session_kept_to_this_computer_comes_back_only_here(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    await keep_session(tmp_path / "state", "r_local1", workspace=project, local=True)
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        status, body, _ = await daemon.call(
            "POST", "/v1/sessions/r_local1/resume", ticket=daemon.ticket()
        )
        assert (status, body["error"]["code"]) == (403, "local_only")
        assert daemon.host_arguments() == []
        status, _ = await daemon.local("POST", "/v1/sessions/r_local1/resume")
        assert status == 201
        assert "--local" in daemon.host_arguments()[-1]


def gone(path: str | Path) -> bool:
    return not os.path.lexists(path)


def _git(folder: Path, *args: str) -> str:
    done = subprocess.run(
        ["git", "-C", str(folder), *args], check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


async def test_a_session_in_a_worktree_is_listed_with_its_repository_merged_and_discarded(
    tmp_path: Path,
) -> None:
    project = tmp_path / "project"
    project.mkdir()
    _git(project, "init", "-q", "-b", "main")
    _git(project, "config", "user.email", "dana@example.com")
    _git(project, "config", "user.name", "Dana")
    (project / "app.py").write_text("one\n")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "first")
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        _, picked = await daemon.local("POST", "/v1/folders", {"path": str(project)})
        status, room = await daemon.local(
            "POST", "/v1/rooms", {"folder": picked["folder"], "worktree": True}
        )
        assert status == 201, room
        arguments = daemon.host_arguments()[-1]
        workspace = Path(arguments[arguments.index("--workspace") + 1])
        assert workspace.parent == tmp_path / "state" / "worktrees"
        assert arguments[arguments.index("--notes-in") + 1] == picked["path"]
        assert (workspace / "app.py").read_text() == "one\n"

        _, rooms = await daemon.local("GET", "/v1/rooms")
        [listed] = rooms["rooms"]
        # It works in its own folder and is listed with the repository it was cut from.
        assert listed["project"]["path"] == str(workspace)
        assert listed["worktree"]["repo"]["path"] == picked["path"]
        assert listed["worktree"]["base"] == "main"

        path = f"/v1/sessions/{room['room']}/worktree"
        status, body, _ = await daemon.call("GET", path, ticket=daemon.ticket())
        assert (status, body["error"]["code"]) == (403, "local_only")
        assert (await daemon.local("GET", path))[1] == {
            "branch": listed["worktree"]["branch"],
            "base": "main",
            "base_ref": "refs/heads/main",
            "ahead": 0,
            "dirty": False,
            "gone": False,
        }

        (workspace / "app.py").write_text("two\n")
        status, merged = await daemon.local("POST", path)
        assert (status, merged) == (200, {"merged": 1, "base": "main"})
        assert (project / "app.py").read_text() == "two\n"

        (workspace / "scratch.txt").write_text("x\n")
        assert (await daemon.local("DELETE", path))[0] == 204
        assert gone(workspace)
        assert _git(project, "branch", "--list", "plural/*") == ""
        assert (await daemon.local("GET", "/v1/rooms"))[1] == {"rooms": []}
        assert (await daemon.local("GET", path))[0] == 404


async def test_a_worktree_is_refused_for_a_folder_that_is_not_a_repository(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        _, picked = await daemon.local("POST", "/v1/folders", {"path": str(project)})
        status, body = await daemon.local(
            "POST", "/v1/rooms", {"folder": picked["folder"], "worktree": True}
        )
        assert (status, body["error"]["code"]) == (409, "not_a_repository")
        assert daemon.host_arguments() == []


async def test_another_agents_session_is_found_by_its_id_where_the_list_leaves_it_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    # The home folder is not a project, so a session there is not offered; a link still names it.
    path = tmp_path / ".claude" / "projects" / "home" / "abc.jsonl"
    path.parent.mkdir(parents=True)
    said = {"type": "user", "cwd": str(tmp_path), "message": {"role": "user", "content": "plan"}}
    path.write_text(json.dumps(said) + "\n")
    async with running_daemon(tmp_path, local_socket=True) as daemon:
        assert await daemon.local("GET", "/v1/imports") == (200, {"sessions": []})
        status, found = await daemon.local("GET", "/v1/imports?session=claude-code:abc")
        assert status == 200
        (session,) = found["sessions"]
        assert (session["id"], session["title"]) == ("claude-code:abc", "plan")
        for other in ("claude-code:other", "codex:../../etc", "r_1"):
            status, found = await daemon.local("GET", f"/v1/imports?session={other}")
            assert (status, found) == (200, {"sessions": []}), other
