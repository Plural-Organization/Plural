import asyncio
import os
import time
from datetime import UTC, datetime
from typing import Final

from plural.core.ports import Clock

_CROCKFORD: Final = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)


# How late `wait_until` may be after the computer slept through the moment.
_CLOCK_CHECK_S: Final = 15.0


async def wait_until(clock: Clock, moment: datetime) -> None:
    """Waits by the clock on the wall. One long sleep does not: on macOS and Linux its timer stands
    still while the computer sleeps, so what runs out by the clock would run out first."""
    while (left := (moment - clock.now()).total_seconds()) > 0:  # noqa: ASYNC110 (nothing tells us of the clock)
        await asyncio.sleep(min(left, _CLOCK_CHECK_S))


class UlidGenerator:
    def new(self, prefix: str) -> str:
        return f"{prefix}{ulid(time.time_ns() // 1_000_000, os.urandom(10))}"


def ulid(timestamp_ms: int, randomness: bytes) -> str:
    value = (timestamp_ms << 80) | int.from_bytes(randomness)
    return "".join(_CROCKFORD[(value >> (5 * i)) & 31] for i in reversed(range(26)))
