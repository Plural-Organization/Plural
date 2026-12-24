import asyncio
import subprocess
import sys
from contextlib import suppress
from pathlib import Path

import pytest

from plural.daemon import rooms as rooms_module
from plural.daemon.rooms import Rooms
from plural.host.control import AgentConfig

# `warm` waits for one line of arguments and then is the host; `host` is a cold start.
FAKE = """
import json, os, sys
mode = sys.argv[1]
if mode == "warm":
    arguments = json.loads(sys.stdin.buffer.readline())
else:
    arguments = sys.argv[1:]
print(json.dumps({"type": "ready", "room": "r_" + mode + str(os.getpid()),
                  "guest_link": "g", "host_link": "h", "args": arguments}), flush=True)
sys.stdin.read()
"""


async def test_a_room_takes_the_idle_host_and_another_is_made_ready(tmp_path: Path) -> None:
    script = tmp_path / "fake.py"
    script.write_text(FAKE)
    rooms = Rooms([sys.executable, str(script)], warm=True)
    await rooms.prewarm()
    idle = rooms._idle  # pyright: ignore[reportPrivateUsage]
    assert idle is not None
    try:
        room = await rooms.start(tmp_path, "t")
        assert room.process is idle
        assert room.room.startswith("r_warm")
        await asyncio.sleep(0.2)
        assert rooms._idle is not None  # pyright: ignore[reportPrivateUsage]
        assert rooms._idle is not idle  # pyright: ignore[reportPrivateUsage]
    finally:
        await rooms.close()
    assert rooms._idle is None  # pyright: ignore[reportPrivateUsage]


async def test_without_warm_hosts_a_room_starts_cold(tmp_path: Path) -> None:
    script = tmp_path / "fake.py"
    script.write_text(FAKE)
    rooms = Rooms([sys.executable, str(script)])
    await rooms.prewarm()
    assert rooms._idle is None  # pyright: ignore[reportPrivateUsage]
    try:
        room = await rooms.start(tmp_path, "t")
        assert room.room.startswith("r_host")
    finally:
        await rooms.close()


@pytest.mark.parametrize(
    ("memory", "env", "expected"),
    [
        (24 * 2**30, False, True),
        (16 * 2**30, False, True),
        (8 * 2**30, False, False),
        (None, False, True),
        (24 * 2**30, True, False),
    ],
)
def test_a_computer_with_little_memory_keeps_no_idle_host(
    monkeypatch: pytest.MonkeyPatch, memory: int | None, env: bool, expected: bool
) -> None:
    monkeypatch.setattr(rooms_module, "memory_bytes", lambda: memory)
    if env:
        monkeypatch.setenv("PLURAL_NO_WARM_HOST", "1")
    else:
        monkeypatch.delenv("PLURAL_NO_WARM_HOST", raising=False)
    assert rooms_module.warm_by_default() is expected
    # A caller's choice still wins.
    assert Rooms(warm=True)._warm is True  # pyright: ignore[reportPrivateUsage]
    assert Rooms(warm=False)._warm is False  # pyright: ignore[reportPrivateUsage]


# Loads what a warm host does, then builds a real one and says which packages came only then.
BUILD = """
import asyncio, importlib, sys
from pathlib import Path
from plural.agent.providers.demo import DemoProvider
from plural.cli.main import WARMED
from plural.host.bootstrap import build_host
from plural.host.config import HostSettings
for module in WARMED:
    importlib.import_module(module)
before = set(sys.modules)
async def build():
    here = Path(sys.argv[1])
    settings = HostSettings(workspace=here, data_dir=here / "state", relay_url=None)
    host = await build_host(settings, provider=DemoProvider())
    print(len([name for name in sys.modules if name not in before]))
    await host.close()
asyncio.run(build())
"""


def test_a_warm_host_has_loaded_what_a_room_needs(tmp_path: Path) -> None:
    # Hundreds of modules loaded once a room is asked for are most of a second of waiting for it.
    built = subprocess.run(
        [sys.executable, "-c", BUILD, str(tmp_path)], capture_output=True, text=True, check=False
    )
    assert built.returncode == 0, built.stderr
    assert int(built.stdout.splitlines()[-1]) < 80


def test_the_memory_reading_is_the_real_one() -> None:
    memory = rooms_module.memory_bytes()
    assert memory is None or memory > 2**30


# Says it is ready or stays silent, never answers, and leaves a file when its stdin ends.
STUCK = """
import json, pathlib, sys
here = pathlib.Path(__file__).parent
if "ready" in sys.argv:
    print(json.dumps({"type": "ready", "room": "r_1", "guest_link": "g", "host_link": "h"}),
          flush=True)
(here / "started").touch()
sys.stdin.read()
(here / "ended").touch()
"""


@pytest.mark.parametrize("title", ["silent", "ready"])
async def test_a_host_nobody_waits_for_any_more_is_stopped(tmp_path: Path, title: str) -> None:
    script = tmp_path / "stuck.py"
    script.write_text(STUCK)
    rooms = Rooms([sys.executable, str(script)], warm=False)
    agent = AgentConfig(preset="demo")
    asked = asyncio.create_task(rooms.start(tmp_path, title, agent=agent))
    async with asyncio.timeout(10):
        while not await asyncio.to_thread((tmp_path / "started").exists):
            await asyncio.sleep(0.02)
    await asyncio.sleep(0.1)
    asked.cancel()
    with suppress(asyncio.CancelledError):
        await asked
    assert await asyncio.to_thread((tmp_path / "ended").exists)
    assert rooms.listing() == []
