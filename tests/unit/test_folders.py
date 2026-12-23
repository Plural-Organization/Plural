from pathlib import Path

from plural.daemon.folders import MAX_FOLDERS, Folders
from plural.daemon.operations import MAX_SESSIONS_LISTED
from plural.daemon.rooms import MAX_ROOMS
from plural.storage.imports import FOLDER_LISTED, LISTED


def test_every_folder_the_lists_name_can_be_opened(tmp_path: Path) -> None:
    # A session or a room in a worktree names two folders: its own and its repository.
    listed = 2 * MAX_SESSIONS_LISTED + 2 * MAX_ROOMS + LISTED + FOLDER_LISTED
    folders = Folders()
    named = [folders.remember(tmp_path / str(number)) for number in range(listed)]
    assert all(folders.get(folder_id) == path for folder_id, path in named)
    assert folders.remember(tmp_path / "0") == named[0]


def test_the_folder_named_longest_ago_is_forgotten(tmp_path: Path) -> None:
    folders = Folders()
    first, _ = folders.remember(tmp_path / "first")
    second, _ = folders.remember(tmp_path / "second")
    folders.remember(tmp_path / "first")
    for number in range(MAX_FOLDERS - 1):
        folders.remember(tmp_path / str(number))
    assert folders.get(first) is not None
    assert folders.get(second) is None
