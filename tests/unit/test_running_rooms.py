import os
from pathlib import Path

import pytest
from tests.system_env import unix_only

from plural.security.paths import real_path
from plural.storage.running import announce, readdress, running_dir, running_rooms, withdraw


@unix_only
def test_a_room_is_listed_while_its_host_lives_and_gone_after(tmp_path: Path) -> None:
    path = announce(tmp_path, room="r_a", host_link="ws://h/r_a?token=t", workspace=Path("/w"))

    assert [entry.room for entry in running_rooms(tmp_path)] == ["r_a"]
    assert path.stat().st_mode & 0o777 == 0o600
    withdraw(path)
    assert running_rooms(tmp_path) == []


def test_a_folder_is_announced_whole(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    announce(tmp_path, room="r_a", host_link="ws://h/r_a", workspace=Path("."))
    assert [entry.workspace for entry in running_rooms(tmp_path)] == [str(real_path(tmp_path))]


def test_a_file_left_by_a_dead_host_is_cleaned_up(tmp_path: Path) -> None:
    path = announce(tmp_path, room="r_b", host_link="ws://h/r_b", workspace=Path("/w"))
    path.write_text(path.read_text().replace(f'"pid":{os.getpid()}', '"pid":999999'))

    assert running_rooms(tmp_path) == []
    assert list(running_dir(tmp_path).iterdir()) == []


def test_new_links_are_written_only_over_the_hosts_own_file(tmp_path: Path) -> None:
    path = announce(tmp_path, room="r_c", host_link="ws://h/r_c", workspace=Path("/w"))
    readdress(
        path, host_link="wss://r/r_c", guest_link="wss://r/r_c?join=j", local_link="ws://l/r_c"
    )
    (entry,) = running_rooms(tmp_path)
    assert (entry.host_link, entry.guest_link, entry.local_link) == (
        "wss://r/r_c",
        "wss://r/r_c?join=j",
        "ws://l/r_c",
    )

    # Another host took the room over since.
    path.write_text(path.read_text().replace(f'"pid":{os.getpid()}', f'"pid":{os.getppid()}'))
    readdress(path, host_link="ws://old", guest_link="ws://old")
    assert running_rooms(tmp_path)[0].host_link == "wss://r/r_c"
