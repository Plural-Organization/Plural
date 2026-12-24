import asyncio
import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from typer.testing import CliRunner

from plural.cli import main
from plural.cli.main import app
from plural.host.bootstrap import remember_session
from plural.host.config import HostSettings
from plural.protocol.events import ParticipantJoined, PromptAccepted
from plural.protocol.models import Delivery, Origin, Participant, Provenance, Role
from plural.storage.session_lock import SessionBusy, SessionLock
from plural.storage.sessions import (
    NAME,
    UNTITLED,
    WATCHING,
    delete_session,
    fork_session,
    list_sessions,
    prompt_seq,
    read_session,
    session_path,
)
from plural.storage.sqlite_store import SqliteEventStore

runner = CliRunner()
START = datetime(2026, 10, 28, 12, 0, tzinfo=UTC)
HOST = Participant(id="p_host", name="vlad", role=Role.HOST, connected=True)
ALIA = Participant(id="p_alia", name="Alia", role=Role.PARTICIPANT, connected=True)
DIRECT = Provenance(initiator_id="p_host", initiator_role=Role.HOST, origin=Origin.DIRECT)


@pytest.fixture(autouse=True)
def data(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    monkeypatch.setenv("PLURAL_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("PLURAL_WORKSPACE", raising=False)
    return tmp_path / "data"


async def make(
    data_dir: Path,
    room: str,
    *,
    when: datetime,
    prompts: tuple[str, ...] = (),
    workspace: Path | None = None,
    title: str | None = None,
) -> None:
    store = await SqliteEventStore.open(session_path(data_dir, room))
    for index, who in enumerate((HOST, ALIA)):
        await store.append(
            ParticipantJoined(participant=who),
            event_id=f"{room}-j{index}",
            ts=when,
            actor_id=who.id,
        )
    for index, text in enumerate(prompts):
        await store.append(
            PromptAccepted(
                prompt_id=f"pm_{index}",
                author_id="p_host",
                text=text,
                delivery=Delivery.NOW,
                provenance=DIRECT,
            ),
            event_id=f"{room}-p{index}",
            ts=when + timedelta(minutes=index + 1),
            actor_id="p_host",
        )
    if workspace is not None:
        settings = HostSettings(workspace=workspace, data_dir=data_dir, title=title)
        await remember_session(store, workspace, settings, when)
    await store.close()


def build(data_dir: Path, room: str, **options: object) -> None:
    asyncio.run(make(data_dir, room, **options))  # type: ignore[arg-type]


def test_a_session_is_listed_with_its_first_prompt_as_the_title(data: Path, tmp_path: Path) -> None:
    folder = tmp_path / "app"
    folder.mkdir()
    build(
        data,
        "r_AAAA1",
        when=START,
        prompts=("\n  fix the login bug\nplease", "second"),
        workspace=folder,
    )
    (info,) = list_sessions(data)
    assert (info.room, info.title, info.workspace) == ("r_AAAA1", "fix the login bug", str(folder))
    assert (info.prompts, info.people) == (2, 2)
    assert info.created_at == START
    assert info.updated_at == START + timedelta(minutes=2)


def test_a_session_says_whether_its_host_shares_it(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("a",))
    assert list_sessions(data)[0].shared is False
    for channel, shared in (("ch_1", True), ("", False)):
        with closing(sqlite3.connect(session_path(data, "r_AAAA1"))) as db, db:
            db.execute("INSERT OR REPLACE INTO meta VALUES ('hub_channel', ?)", (channel,))
        assert list_sessions(data)[0].shared is shared


async def test_a_session_is_kept_here_only_when_it_was_started_so(
    data: Path, tmp_path: Path
) -> None:
    alone = HostSettings(workspace=tmp_path, data_dir=data).model_copy(update={"relay_url": None})
    shared = alone.model_copy(update={"relay_url": "wss://relay.example"})
    for room, first, then in (("r_AAAA1", shared, alone), ("r_BBBB2", alone, shared)):
        await make(data, room, when=START, prompts=("a",))
        store = await SqliteEventStore.open(session_path(data, room))
        await remember_session(store, tmp_path, first, START)
        await remember_session(store, tmp_path, then, START)
        await store.close()
    assert {info.room: info.local for info in list_sessions(data)} == {
        "r_AAAA1": False,
        "r_BBBB2": True,
    }


def test_a_session_says_whether_others_could_reach_it(data: Path) -> None:
    # From before this was kept: it was on the relay, and a second person came in.
    build(data, "r_AAAA1", when=START, prompts=("a",))
    assert list_sessions(data)[0].open is True
    fork_session(data, "r_AAAA1", "r_CCCC3", now=START)
    assert {info.room: info.open for info in list_sessions(data)}["r_CCCC3"] is False
    for relay, reached in (("off", False), ("on", True)):
        with closing(sqlite3.connect(session_path(data, "r_AAAA1"))) as db, db:
            db.execute("INSERT OR REPLACE INTO meta VALUES ('relay', ?)", (relay,))
        assert {info.room: info.open for info in list_sessions(data)}["r_AAAA1"] is reached
    # A fork has a link of its own, which nobody was given.
    fork_session(data, "r_AAAA1", "r_DDDD4", now=START)
    assert {info.room: info.open for info in list_sessions(data)}["r_DDDD4"] is False


def test_a_link_to_a_file_is_named_in_a_title_by_the_file(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("Fix [plan.md](plural-attachment:att_1) now",))
    assert list_sessions(data)[0].title == "Fix plan.md now"


def test_a_chosen_title_wins_and_a_long_prompt_is_cut(data: Path, tmp_path: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("x" * 200,))
    assert list_sessions(data)[0].title == "x" * 79 + "…"
    folder = tmp_path / "app"
    folder.mkdir()
    build(data, "r_BBBB2", when=START, prompts=("hello",), workspace=folder, title="refactor auth")
    assert {info.room: info.title for info in list_sessions(data)}["r_BBBB2"] == "refactor auth"


def test_the_first_prompt_is_told_whole_beside_the_title(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("fix  the login\n" + "x" * 200,))
    (info,) = list_sessions(data)
    assert (info.title, info.asked) == ("fix  the login", "fix the login " + "x" * 200)
    assert (info.named, info.titled) == (False, False)


async def set_name(data: Path, room: str, name: str) -> None:
    store = await SqliteEventStore.open(session_path(data, room))
    await store.set_meta(NAME, name)
    await store.close()


def test_a_name_the_agent_gave_shows_until_a_person_chooses_one(data: Path, tmp_path: Path) -> None:
    folder = tmp_path / "app"
    folder.mkdir()
    build(data, "r_AAAA1", when=START, prompts=("x" * 200,))
    build(data, "r_BBBB2", when=START, prompts=("hello",), workspace=folder, title="Chosen")
    for room in ("r_AAAA1", "r_BBBB2"):
        asyncio.run(set_name(data, room, "Login loop"))
    found = {info.room: (info.title, info.titled) for info in list_sessions(data)}
    assert found == {"r_AAAA1": ("Login loop", False), "r_BBBB2": ("Chosen", True)}


def test_a_fork_keeps_the_name_while_it_keeps_the_first_prompt(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("one", "two"))
    asyncio.run(set_name(data, "r_AAAA1", "Login loop"))
    for room, prompt, title in (
        ("r_LATE1", "pm_1", "Login loop"),
        ("r_FIRST1", "pm_0", UNTITLED),
    ):
        cut = prompt_seq(data, "r_AAAA1", prompt)
        fork_session(data, "r_AAAA1", room, before_seq=cut, now=START)
        info = read_session(session_path(data, room))
        assert info is not None
        assert info.title == title


def test_the_newest_session_comes_first_and_the_folder_filters(data: Path, tmp_path: Path) -> None:
    one, two = tmp_path / "one", tmp_path / "two"
    one.mkdir()
    two.mkdir()
    build(data, "r_OLD01", when=START, prompts=("a",), workspace=one)
    build(data, "r_NEW02", when=START + timedelta(days=1), prompts=("b",), workspace=two)
    build(data, "r_MID03", when=START + timedelta(hours=5), prompts=("c",), workspace=one)
    assert [info.room for info in list_sessions(data)] == ["r_NEW02", "r_MID03", "r_OLD01"]
    assert [info.room for info in list_sessions(data, workspace=one)] == ["r_MID03", "r_OLD01"]


def test_a_session_without_a_prompt_and_a_broken_file_do_not_break_the_list(data: Path) -> None:
    build(data, "r_EMPTY1", when=START)
    session_path(data, "r_JUNK01").write_bytes(b"not a database")
    (info,) = list_sessions(data)
    assert (info.room, info.title, info.prompts) == ("r_EMPTY1", "(no prompt yet)", 0)
    assert read_session(session_path(data, "r_JUNK01")) is None


def test_no_sessions_folder_is_an_empty_list(data: Path) -> None:
    assert list_sessions(data) == []


@pytest.mark.parametrize("room", ["../x", "r_", "r_a/b", "r_x y", "x_AAAA", "r_" + "a" * 90])
def test_an_id_that_is_not_a_session_id_is_refused(data: Path, room: str) -> None:
    with pytest.raises(ValueError, match="not a session id"):
        session_path(data, room)
    with pytest.raises(ValueError, match="not a session id"):
        delete_session(data, room)


def test_deleting_removes_the_log_and_its_side_files(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("a",))
    path = session_path(data, "r_AAAA1")
    path.with_name(path.name + "-wal").write_bytes(b"x")
    path.with_name(path.name + ".before-takeover-1").write_bytes(b"x")
    folders = [data / name for name in ("attachments", "team-skills", "logs/requests")]
    for folder in folders:
        for room in ("r_AAAA1", "r_BBBB2"):
            (folder / room).mkdir(parents=True)
            (folder / room / "file").write_text("x")
    assert delete_session(data, "r_AAAA1") is True
    assert list(path.parent.iterdir()) == []
    assert [[kept.name for kept in folder.iterdir()] for folder in folders] == [["r_BBBB2"]] * 3
    assert delete_session(data, "r_AAAA1") is False


def test_a_session_a_host_serves_is_not_deleted(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("a",))
    path = session_path(data, "r_AAAA1")
    held = SessionLock.take(path)
    with pytest.raises(SessionBusy):
        delete_session(data, "r_AAAA1")
    assert path.exists()
    held.release()
    assert delete_session(data, "r_AAAA1") is True


def test_the_sessions_command_gives_json_for_scripts(data: Path, tmp_path: Path) -> None:
    folder = tmp_path / "app"
    folder.mkdir()
    build(data, "r_AAAA1", when=START, prompts=("a",), workspace=folder)
    build(data, "r_BBBB2", when=START + timedelta(hours=1), prompts=("b",))
    result = runner.invoke(app, ["sessions", "--json"])
    assert result.exit_code == 0
    assert [entry["room"] for entry in json.loads(result.output)] == ["r_BBBB2", "r_AAAA1"]
    scoped = runner.invoke(app, ["sessions", "--json", "--workspace", str(folder)])
    assert [entry["room"] for entry in json.loads(scoped.output)] == ["r_AAAA1"]


def test_the_sessions_json_names_the_session_a_fork_came_from(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("a", "b"))
    fork_session(data, "r_AAAA1", "r_CCCC3", now=START + timedelta(hours=2))
    listed = json.loads(runner.invoke(app, ["sessions", "--json"]).output)
    found = {entry["room"]: entry for entry in listed}
    assert found["r_CCCC3"]["forked_from"] == "r_AAAA1"
    assert found["r_AAAA1"]["forked_from"] is None


def test_a_fork_names_the_prompt_it_was_cut_before_and_can_be_forked_again(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("a", "b"))
    fork_session(data, "r_AAAA1", "r_CCCC3", before_prompt_id="p_b", now=START + timedelta(hours=2))
    fork_session(data, "r_CCCC3", "r_DDDD4", now=START + timedelta(hours=3))
    listed = json.loads(runner.invoke(app, ["sessions", "--json"]).output)
    found = {entry["room"]: entry for entry in listed}
    assert (found["r_CCCC3"]["forked_from"], found["r_CCCC3"]["forked_before"]) == (
        "r_AAAA1",
        "p_b",
    )
    assert (found["r_DDDD4"]["forked_from"], found["r_DDDD4"]["forked_before"]) == (
        "r_CCCC3",
        None,
    )
    assert found["r_AAAA1"]["forked_before"] is None


def test_a_fork_starts_without_the_links_of_the_session_it_came_from(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("a",))
    links = {"room_link": "code", WATCHING: f"code {(START + timedelta(days=1)).isoformat()}"}
    with closing(sqlite3.connect(session_path(data, "r_AAAA1"))) as db, db:
        db.executemany("INSERT INTO meta VALUES (?, ?)", links.items())
    fork_session(data, "r_AAAA1", "r_CCCC3", now=START)
    with closing(sqlite3.connect(session_path(data, "r_CCCC3"))) as db:
        kept = {key for (key,) in db.execute("SELECT key FROM meta")}
    assert not links.keys() & kept


def test_the_sessions_table_names_the_title_and_the_full_id(data: Path) -> None:
    build(data, "r_01M61965AM97DT4NBFAZJ6V6VT", when=START, prompts=("fix the login bug",))
    result = runner.invoke(app, ["sessions"])
    assert "fix the login bug" in result.output
    assert "r_01M61965AM97DT4NBFAZJ6V6VT" in result.output


def test_rm_asks_unless_told_not_to_and_refuses_a_bad_id(data: Path) -> None:
    build(data, "r_AAAA1", when=START, prompts=("a",))
    assert runner.invoke(app, ["rm", "r_AAAA1"], input="n\n").exit_code == 1
    assert read_session(session_path(data, "r_AAAA1")) is not None
    assert runner.invoke(app, ["rm", "r_AAAA1", "--yes"]).exit_code == 0
    assert read_session(session_path(data, "r_AAAA1")) is None
    assert runner.invoke(app, ["rm", "r_AAAA1", "--yes"]).exit_code == 1
    assert runner.invoke(app, ["rm", "../../etc/passwd", "--yes"]).exit_code == 2


def host_settings(monkeypatch: pytest.MonkeyPatch, arguments: list[str]) -> HostSettings | None:
    seen: list[HostSettings] = []

    async def fake_host(settings: HostSettings, *, machine: bool) -> None:
        seen.append(settings)

    monkeypatch.setattr(main, "_host", fake_host)
    result = runner.invoke(app, ["host", *arguments])
    return seen[0] if result.exit_code == 0 and seen else None


def test_resuming_a_room_goes_back_to_the_folder_it_worked_in(
    data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "app"
    folder.mkdir()
    build(data, "r_AAAA1", when=START, prompts=("a",), workspace=folder)
    settings = host_settings(monkeypatch, ["--room", "r_AAAA1"])
    assert settings is not None
    assert settings.workspace == folder
    elsewhere = tmp_path / "other"
    elsewhere.mkdir()
    chosen = host_settings(monkeypatch, ["--room", "r_AAAA1", "--workspace", str(elsewhere)])
    assert chosen is not None
    assert chosen.workspace == elsewhere


def test_resuming_says_so_when_the_room_or_its_folder_is_gone(
    data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "app"
    folder.mkdir()
    build(data, "r_AAAA1", when=START, prompts=("a",), workspace=folder)
    folder.rmdir()
    assert host_settings(monkeypatch, ["--room", "r_AAAA1"]) is None
    result = runner.invoke(app, ["host", "--room", "r_AAAA1"])
    assert "folder of this session is gone" in result.output
    unknown = runner.invoke(app, ["host", "--room", "r_NOPE01"])
    assert unknown.exit_code == 1
    assert "no session r_NOPE01" in unknown.output


def test_a_title_is_stored_with_the_session(data: Path, tmp_path: Path) -> None:
    folder = tmp_path / "app"
    folder.mkdir()
    build(data, "r_AAAA1", when=START, prompts=("hello",), workspace=folder, title="refactor auth")
    assert read_session(session_path(data, "r_AAAA1")) is not None
    info = list_sessions(data)[0]
    assert (info.title, info.host_name) == ("refactor auth", "host")
