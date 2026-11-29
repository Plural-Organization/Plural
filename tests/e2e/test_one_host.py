"""One session has one host on a computer: a second would write the same log and take the room."""

from pathlib import Path

import pytest

from plural.host.bootstrap import build_host
from plural.host.config import HostSettings
from plural.host.providers import ConfigError
from tests.doubles import FakeProvider
from tests.e2e.support import free_port

ROOM = "r_one_host_e2e"


def settings(tmp_path: Path) -> HostSettings:
    workspace = tmp_path / "ws"
    workspace.mkdir(exist_ok=True)
    return HostSettings(
        workspace=workspace,
        data_dir=tmp_path / "data",
        port=free_port(),
        provider="fake",
        room=ROOM,
    )


async def test_a_session_that_is_being_hosted_cannot_be_hosted_twice(tmp_path: Path) -> None:
    first = await build_host(settings(tmp_path), provider=FakeProvider([]))
    try:
        with pytest.raises(ConfigError, match="already running"):
            await build_host(settings(tmp_path), provider=FakeProvider([]))
    finally:
        await first.close()
    again = await build_host(settings(tmp_path), provider=FakeProvider([]))
    await again.close()
