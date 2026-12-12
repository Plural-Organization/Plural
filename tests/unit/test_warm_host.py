import asyncio
import sys
from pathlib import Path

import pytest

from plural.daemon import rooms as rooms_module
from plural.daemon.rooms import Rooms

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


def test_the_memory_reading_is_the_real_one() -> None:
    memory = rooms_module.memory_bytes()
    assert memory is None or memory > 2**30
