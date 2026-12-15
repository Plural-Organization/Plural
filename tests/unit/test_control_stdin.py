import asyncio
import os
import sys

import pytest

from plural.host.control import read_lines, stream_of


class Seen:
    """The lines a reader handed on, and a way to wait for the next of them."""

    def __init__(self) -> None:
        self.lines: list[str] = []
        self._more = asyncio.Condition()

    async def handle(self, line: str) -> None:
        async with self._more:
            self.lines.append(line)
            self._more.notify_all()

    async def reach(self, count: int) -> None:
        async with self._more:
            await asyncio.wait_for(self._more.wait_for(lambda: len(self.lines) >= count), 10)


# Without the thread only where the loop can watch the pipe itself: on Windows it cannot, which
# is what the thread is for.
WAYS = [True] if sys.platform == "win32" else [False, True]


@pytest.mark.parametrize("threaded", WAYS)
async def test_lines_arrive_as_they_are_written_and_the_end_is_seen(threaded: bool) -> None:
    read_end, write_end = os.pipe()
    seen = Seen()

    with os.fdopen(read_end, "rb") as source:
        reader = await stream_of(source, limit=1 << 20, threaded=threaded)
        reading = asyncio.create_task(read_lines(reader, seen.handle))
        os.write(write_end, b'{"id": 1}\n')
        # Before the pipe is closed: a host answers its parent while the parent still waits.
        await seen.reach(1)
        assert seen.lines == ['{"id": 1}']
        os.write(write_end, b'{"id": 2}\n{"id"')
        os.write(write_end, b": 3}\n")
        await seen.reach(3)
        os.close(write_end)
        # The parent is gone: reading ends, which is what stops the host.
        await asyncio.wait_for(reading, 5)

    assert sorted(seen.lines) == ['{"id": 1}', '{"id": 2}', '{"id": 3}']


async def test_a_long_line_arrives_whole_through_the_thread() -> None:
    read_end, write_end = os.pipe()
    seen = Seen()
    long = "x" * 300_000

    with os.fdopen(read_end, "rb") as source:
        reader = await stream_of(source, limit=1 << 20, threaded=True)
        reading = asyncio.create_task(read_lines(reader, seen.handle))
        await asyncio.to_thread(os.write, write_end, f"{long}\n".encode())
        await seen.reach(1)
        os.close(write_end)
        await asyncio.wait_for(reading, 10)

    assert seen.lines == [long]
