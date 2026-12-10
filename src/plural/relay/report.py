"""Reads a relay's journal and says who came back (relay/journal.py writes it)."""

import sqlite3
from collections import defaultdict
from collections.abc import Collection, Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from pathlib import Path

WEEKS_AFTER = 4


@dataclass(frozen=True, slots=True)
class Event:
    at: datetime
    kind: str
    room: str
    host: str
    peer: str


@dataclass(slots=True)
class HostRow:
    """One host key: a person's computer, as far as the relay can tell."""

    host: str
    first_day: date
    last_day: date
    active_days: int
    # Days with a guest from an address the host itself never used: someone else, most likely.
    shared_days: int
    # Days with any guest at all, the host's own browser or second computer included.
    guest_days: int
    guest_addresses: int
    signed_in: bool


@dataclass(slots=True)
class Cohort:
    """The hosts first seen in one week, and how many of them were active in each later week."""

    week: date
    hosts: int
    shared: int
    # None for a week that has not ended yet.
    returned: list[int | None] = field(default_factory=list[int | None])


@dataclass(slots=True)
class Report:
    hosts: list[HostRow]
    cohorts: list[Cohort]

    @property
    def came_back(self) -> int:
        return sum(row.active_days > 1 for row in self.hosts)

    @property
    def shared_once(self) -> int:
        return sum(row.shared_days > 0 for row in self.hosts)

    @property
    def shared_again(self) -> int:
        return sum(row.shared_days > 1 for row in self.hosts)


def read(path: Path) -> list[Event]:
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        rows = db.execute("SELECT at, kind, room, host, peer FROM events ORDER BY at").fetchall()
    return [
        Event(datetime.fromisoformat(at), kind, room, host, peer)
        for at, kind, room, host, peer in rows
    ]


def signed_in_hosts(path: Path) -> set[str]:
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        rows = db.execute("SELECT DISTINCT host FROM events WHERE account IS NOT NULL").fetchall()
    return {host for (host,) in rows}


def summarize(
    events: Iterable[Event],
    today: date,
    *,
    signed_in: Collection[str] = (),
    exclude: Collection[str] = (),
) -> Report:
    active: dict[str, set[date]] = defaultdict(set)
    own: dict[str, set[str]] = defaultdict(set)
    guests: dict[str, list[tuple[date, str]]] = defaultdict(list)
    for event in events:
        if event.host in exclude:
            continue
        day = event.at.date()
        if event.kind == "host_connected":
            active[event.host].add(day)
            own[event.host].add(event.peer)
        elif event.kind == "guest_joined":
            guests[event.host].append((day, event.peer))
    rows: list[HostRow] = []
    for host, days in active.items():
        others = [(day, peer) for day, peer in guests[host] if peer not in own[host]]
        rows.append(
            HostRow(
                host=host,
                first_day=min(days),
                last_day=max(days),
                active_days=len(days),
                shared_days=len({day for day, _ in others}),
                guest_days=len({day for day, _ in guests[host]}),
                guest_addresses=len({peer for _, peer in others}),
                signed_in=host in signed_in,
            )
        )
    rows.sort(key=lambda row: (row.first_day, row.host))
    return Report(hosts=rows, cohorts=_cohorts(rows, active, today))


def _cohorts(rows: list[HostRow], active: dict[str, set[date]], today: date) -> list[Cohort]:
    by_week: dict[date, list[HostRow]] = defaultdict(list)
    for row in rows:
        by_week[_week(row.first_day)].append(row)
    cohorts: list[Cohort] = []
    for week in sorted(by_week):
        members = by_week[week]
        cohort = Cohort(
            week=week, hosts=len(members), shared=sum(row.shared_days > 0 for row in members)
        )
        for after in range(1, WEEKS_AFTER + 1):
            later = week + timedelta(weeks=after)
            if later + timedelta(weeks=1) > today:
                cohort.returned.append(None)
                continue
            cohort.returned.append(
                sum(any(_week(day) == later for day in active[row.host]) for row in members)
            )
        cohorts.append(cohort)
    return cohorts


def _week(day: date) -> date:
    return day - timedelta(days=day.weekday())
