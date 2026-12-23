"""What time it is for a service this computer talks to.

The accounts service refuses a signature made more than a minute from its own time, and what it
signs for a page or a guest lasts a minute. A computer's clock may be minutes off (a Linux without
time sync, a virtual machine that slept), so what the two judge by time goes by the clock of the
service, which it tells in the `Date` of every answer. From one answer to the next it is measured
by a clock nobody sets: this computer's own may be put right meanwhile.
"""

import sys
import time
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

# What the clock of each service said when the steady clock here stood at zero, by its address.
_began: dict[str, datetime] = {}


def _steady() -> timedelta:
    """Time that passes, asleep too, and that setting the clock does not change. `time.monotonic`
    stands still while a Mac or a Linux sleeps."""
    if sys.platform == "win32":
        return timedelta(seconds=time.monotonic())
    clock = time.CLOCK_BOOTTIME if sys.platform == "linux" else time.CLOCK_MONOTONIC
    return timedelta(seconds=time.clock_gettime(clock))


def _address(url: str) -> str:
    return urlsplit(url).netloc.lower()


def heard(url: str, date: str | None) -> None:
    """An answer from `url` said this `Date`."""
    try:
        said = parsedate_to_datetime(date or "")
    except (TypeError, ValueError):
        return
    if said.tzinfo is not None:
        _began[_address(url)] = said - _steady()


def ahead(url: str) -> timedelta:
    """How far the clock of the service is ahead of this computer's."""
    return service_now(url) - datetime.now(UTC)


def service_now(url: str) -> datetime:
    """The time by the clock of the service at `url`; by this computer's until it has answered."""
    began = _began.get(_address(url))
    return datetime.now(UTC) if began is None else began + _steady()
