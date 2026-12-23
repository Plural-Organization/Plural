"""Deleting a shared session deletes it for everyone: its channel stops showing it first."""

import asyncio
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

import pytest
from typer.testing import CliRunner

from plural.agent_setup import AgentSetup
from plural.cli.main import app
from plural.daemon.operations import Operations, Problem
from plural.daemon.rooms import Rooms
from plural.host.account import AccountStore
from plural.host.hub import HubClient, HubRefused, HubUnreachable
from plural.protocol.events import ParticipantJoined
from plural.protocol.models import Participant, Role
from plural.storage.session_lock import SessionLock
from plural.storage.sessions import HUB_ACCOUNT, HUB_CHANNEL, hub_channel, session_path
from plural.storage.sqlite_store import SqliteEventStore

ROOM = "r_AAAA1"


async def make(state: Path, channel: str | None) -> Path:
    path = session_path(state, ROOM)
    store = await SqliteEventStore.open(path)
    host = Participant(id="p_host", name="vlad", role=Role.HOST, connected=True)
    at = datetime(2026, 12, 19, 12, 0, tzinfo=UTC)
    await store.append(ParticipantJoined(participant=host), event_id="e1", ts=at, actor_id=host.id)
    if channel is not None:
        await store.set_meta(HUB_CHANNEL, channel)
    await store.close()
    return path


class Hub:
    account = "a_vlad vlad@example.com"
    sharer: str | None = None  # not known for a session from before it was remembered

    def shared_by(self, room: str) -> str | None:
        return self.sharer

    def __init__(self, fails: Exception | None = None) -> None:
        self.fails = fails
        self.asked: list[tuple[str, str]] = []

    async def forward(self, method: str, path: str, data: bytes = b"", **_: object) -> bytes:
        self.asked.append((method, path))
        if self.fails is not None:
            raise self.fails
        return b""


class Rooms_:
    def running(self, room: str) -> None:
        return None

    async def stop(self, room: str) -> None:
        return None


def operations(state: Path, hub: Hub) -> Operations:
    return Operations(
        state, cast("Rooms", Rooms_()), cast("AgentSetup", object()), cast("HubClient", hub)
    )


async def test_a_shared_session_leaves_its_channel_then_is_deleted(tmp_path: Path) -> None:
    path = await make(tmp_path, "ch_1")
    hub = Hub()
    await operations(tmp_path, hub).delete_session(ROOM)
    assert hub.asked == [("DELETE", f"/v1/channels/ch_1/rooms/{ROOM}")]
    assert not path.exists()


async def test_a_room_the_hub_no_longer_shows_is_deleted_all_the_same(tmp_path: Path) -> None:
    path = await make(tmp_path, "ch_1")
    gone = Hub(HubRefused(404, "not_found", "no such room"))
    await operations(tmp_path, gone).delete_session(ROOM)
    assert not path.exists()


async def test_a_room_another_account_shared_is_kept_and_they_are_named(tmp_path: Path) -> None:
    path = await make(tmp_path, "ch_1")
    store = await SqliteEventStore.open(path)
    await store.set_meta(HUB_ACCOUNT, "a_tam tam@example.com")
    await store.close()
    hub = Hub(HubRefused(404, "not_found", "no such room"))
    hub.sharer = HubClient(AccountStore(tmp_path)).shared_by(ROOM)
    with pytest.raises(Problem, match=r"still sees .* shared as tam@example\.com, sign in"):
        await operations(tmp_path, hub).delete_session(ROOM)
    assert path.exists()
    hub.account = hub.sharer or ""
    await operations(tmp_path, hub).delete_session(ROOM)
    assert not path.exists()


@pytest.mark.parametrize(
    "fails",
    [
        HubUnreachable("down"),
        HubRefused(401, "signed_out", "sign in"),
        HubRefused(403, "forbidden", "not yours"),
        HubRefused(403, "wrong_machine", "another computer"),
    ],
)
async def test_a_session_the_hub_still_shows_is_kept(tmp_path: Path, fails: Exception) -> None:
    path = await make(tmp_path, "ch_1")
    with pytest.raises(Problem, match="still sees"):
        await operations(tmp_path, Hub(fails)).delete_session(ROOM)
    assert path.exists()
    assert hub_channel(tmp_path, ROOM) == "ch_1"


async def test_a_session_a_host_still_serves_stays_on_the_hub(tmp_path: Path) -> None:
    path = await make(tmp_path, "ch_1")
    held = SessionLock.take(path)
    hub = Hub()
    with pytest.raises(Problem, match="still serves"):
        await operations(tmp_path, hub).delete_session(ROOM)
    held.release()
    assert hub.asked == []
    assert path.exists()


async def test_a_private_session_never_asks_the_hub(tmp_path: Path) -> None:
    path = await make(tmp_path, None)
    hub = Hub()
    await operations(tmp_path, hub).delete_session(ROOM)
    assert hub.asked == []
    assert not path.exists()


async def test_a_channel_that_is_not_a_hub_id_never_goes_into_a_path(tmp_path: Path) -> None:
    await make(tmp_path, "../orgs/x")
    hub = Hub()
    await operations(tmp_path, hub).delete_session(ROOM)
    assert hub.asked == []


def test_the_rm_command_keeps_a_shared_session_it_cannot_take_off_the_hub(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    data = tmp_path / "data"
    monkeypatch.setenv("PLURAL_DATA_DIR", str(data))
    path = asyncio.run(make(data, "ch_1"))
    # This computer is not signed in, so the hub refuses to take the room off.
    result = CliRunner().invoke(app, ["rm", ROOM, "--yes"])
    assert path.exists()
    assert result.exit_code == 1
    assert "still sees" in result.output
