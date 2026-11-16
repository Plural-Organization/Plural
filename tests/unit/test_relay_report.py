from datetime import UTC, date, datetime

from plural.relay.report import Event, summarize


def _event(day: str, kind: str, host: str, peer: str, room: str = "r") -> Event:
    return Event(
        datetime.fromisoformat(f"{day}T12:00:00").replace(tzinfo=UTC), kind, room, host, peer
    )


def test_a_host_that_connects_on_two_days_came_back() -> None:
    report = summarize(
        [
            _event("2026-11-02", "host_connected", "h1", "a"),
            _event("2026-11-02", "host_connected", "h1", "a"),
            _event("2026-11-05", "host_connected", "h1", "a"),
            _event("2026-11-03", "host_connected", "h2", "b"),
        ],
        date(2026, 11, 30),
    )

    assert [(row.host, row.active_days) for row in report.hosts] == [("h1", 2), ("h2", 1)]
    assert report.came_back == 1


def test_a_guest_from_the_hosts_own_address_is_not_someone_else() -> None:
    report = summarize(
        [
            _event("2026-11-02", "host_connected", "h1", "home"),
            _event("2026-11-02", "guest_joined", "h1", "home"),
            _event("2026-11-03", "host_connected", "h1", "cafe"),
            _event("2026-11-03", "guest_joined", "h1", "home"),
            _event("2026-11-04", "guest_joined", "h1", "friend"),
        ],
        date(2026, 11, 30),
    )

    row = report.hosts[0]
    assert (row.guest_days, row.shared_days, row.guest_addresses) == (3, 1, 1)
    assert (report.shared_once, report.shared_again) == (1, 0)


def test_a_cohort_counts_who_was_active_in_each_later_week() -> None:
    report = summarize(
        [
            _event("2026-11-03", "host_connected", "h1", "a"),
            _event("2026-11-04", "host_connected", "h2", "b"),
            _event("2026-11-10", "host_connected", "h1", "a"),
            _event("2026-11-24", "host_connected", "h1", "a"),
            _event("2026-11-11", "host_connected", "h3", "c"),
        ],
        date(2026, 11, 30),
    )

    first, second = report.cohorts
    assert (first.week, first.hosts, first.returned) == (date(2026, 11, 2), 2, [1, 0, 1, None])
    assert (second.week, second.hosts, second.returned) == (
        date(2026, 11, 9),
        1,
        [0, 0, None, None],
    )


def test_a_week_still_running_is_not_counted_as_nobody() -> None:
    report = summarize([_event("2026-11-03", "host_connected", "h1", "a")], date(2026, 11, 12))

    assert report.cohorts[0].returned == [None, None, None, None]


def test_an_excluded_host_is_left_out_with_its_guests() -> None:
    report = summarize(
        [
            _event("2026-11-03", "host_connected", "mine", "a"),
            _event("2026-11-03", "guest_joined", "mine", "b"),
            _event("2026-11-03", "host_connected", "h1", "c"),
        ],
        date(2026, 11, 30),
        exclude=["mine"],
    )

    assert [row.host for row in report.hosts] == ["h1"]
