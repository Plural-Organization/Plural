import asyncio
import json
import sys
from collections.abc import Mapping
from pathlib import Path

import pytest
from structlog.testing import capture_logs

from plural.daemon import rooms
from plural.daemon.rooms import HostControl, Rooms

LINKS = {"type": "links", "host_link": "ws://h/r?token=new", "local_link": "ws://l/r?token=new"}


async def test_the_links_a_host_sends_unasked_reach_whoever_keeps_them() -> None:
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-c",
        f"print({json.dumps(json.dumps(LINKS))}, flush=True)",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    control = HostControl(process)
    told: list[Mapping[str, object]] = []
    control.on_links = told.append
    await control.reading
    await process.wait()
    assert told == [LINKS]


NOISY = """
import json, sys
print(json.dumps({"type": "ready", "room": "r_1", "guest_link": "g", "host_link": "h"}), flush=True)
for line in sys.stdin:
    sys.stderr.write("something is off " * 40_000 + "\\nthe last of it\\n")
    sys.stderr.flush()
    answer = {"id": json.loads(line)["id"], "ok": True, "host_link": "h2", "guest_link": "g2"}
    print(json.dumps(answer), flush=True)
    if answer["id"] and "relay_off" in line:
        sys.exit(3)
"""


async def test_a_host_that_complains_a_lot_goes_on_and_its_last_words_are_kept(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rooms, "CONTROL_TIMEOUT_S", 10)
    script = tmp_path / "host.py"
    script.write_text(NOISY)
    running = Rooms([sys.executable, str(script)])
    room = await running.start(tmp_path, None)
    with capture_logs() as logs:
        for _ in range(3):
            assert await running.set_relay("r_1", on=True) is room
        await running.set_relay("r_1", on=False)
        assert room.watcher is not None
        await asyncio.wait_for(room.watcher, 10)
    assert running.listing() == []
    [ended] = [line for line in logs if line["event"] == "daemon.room_ended"]
    assert (ended["code"], ended["error"].splitlines()[-1]) == (3, "the last of it")
