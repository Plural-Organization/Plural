from datetime import UTC, datetime, timedelta

from plural.security.replay import ReplayGuard

START = datetime(2026, 10, 29, 12, 0, tzinfo=UTC)


def test_a_key_is_fresh_once_and_forgotten_after_the_window() -> None:
    guard = ReplayGuard(timedelta(minutes=2))
    assert guard.fresh("a", START)
    assert not guard.fresh("a", START + timedelta(minutes=1))
    assert guard.fresh("b", START + timedelta(minutes=1))
    assert guard.fresh("a", START + timedelta(minutes=3))


def test_a_key_is_kept_until_what_it_vouches_for_expires() -> None:
    # A relay ticket stays valid until its exp, however long that is past the window.
    guard = ReplayGuard(timedelta(minutes=2))
    assert guard.fresh("a", START, until=START + timedelta(hours=1))
    assert not guard.fresh("a", START + timedelta(minutes=30))
    assert guard.fresh("a", START + timedelta(hours=1, minutes=1))
