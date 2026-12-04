from plural.host.transport.relay_link import (
    BACKOFF_CAP_S,
    BACKOFF_START_S,
    RATE_LIMITED,
    backoff_delay,
)


def test_backoff_doubles_up_to_the_cap() -> None:
    steps = [backoff_delay(n, jitter=0.5) for n in range(10)]
    assert steps[:5] == [1.0, 2.0, 4.0, 8.0, 16.0]
    assert steps[-1] == BACKOFF_CAP_S
    assert steps == sorted(steps)


def test_jitter_spreads_a_step_without_passing_the_cap() -> None:
    low, high = backoff_delay(3, jitter=0.0), backoff_delay(3, jitter=0.999)
    assert low == 8 * 0.75
    assert 9.9 < high < 10
    assert backoff_delay(20, jitter=0.999) == BACKOFF_CAP_S
    assert BACKOFF_START_S * 0.75 <= backoff_delay(0) <= BACKOFF_START_S * 1.25


def test_the_limit_close_code_is_the_relays() -> None:
    assert RATE_LIMITED == 4429
