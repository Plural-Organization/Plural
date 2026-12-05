import asyncio
import sys
from pathlib import Path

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
