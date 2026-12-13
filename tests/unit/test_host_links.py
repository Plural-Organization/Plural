import asyncio
import json
import sys
from collections.abc import Mapping

from plural.daemon.rooms import HostControl

LINKS = {"type": "links", "host_link": "ws://h/r?token=new", "local_link": "ws://l/r?token=new"}


async def test_the_links_a_host_sends_unasked_reach_whoever_keeps_them() -> None:
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-c",
        f"print({json.dumps(json.dumps(LINKS))}, flush=True)",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
    )
    control = HostControl(process)
    told: list[Mapping[str, object]] = []
    control.on_links = told.append
    await control.reading
    await process.wait()
    assert told == [LINKS]
