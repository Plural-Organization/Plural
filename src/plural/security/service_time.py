"""What time it is for a service this computer talks to.

The accounts service refuses a signature made more than a minute from its own time, and what it
signs for a page or a guest lasts a minute. A computer's clock may be minutes off (a Linux without
time sync, a virtual machine that slept), so what the two judge by time goes by the clock of the
service, which it tells in the `Date` of every answer.
"""

from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

# How far the clock of each service is ahead of this computer's, by the service's address.
_ahead: dict[str, timedelta] = {}


def _address(url: str) -> str:
    return urlsplit(url).netloc.lower()


def heard(url: str, date: str | None) -> None:
    """An answer from `url` said this `Date`."""
    try:
        _ahead[_address(url)] = parsedate_to_datetime(date or "") - datetime.now(UTC)
    except (TypeError, ValueError):
        return  # no date, or not one with a zone


def ahead(url: str) -> timedelta:
    return _ahead.get(_address(url), timedelta(0))


def service_now(url: str) -> datetime:
    """The time by the clock of the service at `url`; by this computer's until it has answered."""
    return datetime.now(UTC) + ahead(url)
