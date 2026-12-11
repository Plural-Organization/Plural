"""How long a busy provider is left alone before the next try."""

import pytest

from plural.agent.providers.base import ProviderBusy, retry_after_s
from plural.agent.providers.resilient import MAX_RETRY_AFTER_S, retry_delay


def test_the_backoff_doubles_and_is_spread_over_its_upper_half() -> None:
    assert retry_delay(2.0, 0, None, 1.0) == pytest.approx(2.0)
    assert retry_delay(2.0, 0, None, 0.0) == pytest.approx(1.0)
    assert retry_delay(2.0, 2, None, 1.0) == pytest.approx(8.0)
    assert retry_delay(2.0, 2, None, 0.5) == pytest.approx(6.0)


def test_a_wait_the_provider_asked_for_is_kept_when_it_is_longer() -> None:
    assert retry_delay(2.0, 0, 15.0, 1.0) == pytest.approx(15.0)
    assert retry_delay(2.0, 3, 1.0, 1.0) == pytest.approx(16.0)


def test_a_very_long_asked_wait_is_capped() -> None:
    assert retry_delay(2.0, 0, 3600.0, 1.0) == pytest.approx(MAX_RETRY_AFTER_S)


def test_the_asked_wait_is_read_from_either_header() -> None:
    assert retry_after_s({"retry-after": "12"}) == pytest.approx(12.0)
    assert retry_after_s({"retry-after-ms": "1500", "retry-after": "9"}) == pytest.approx(1.5)
    assert retry_after_s({"retry-after": "Wed, 21 Oct 2026 07:28:00 GMT"}) is None
    assert retry_after_s({"retry-after": "-3"}) is None
    assert retry_after_s({}) is None


def test_a_busy_error_carries_the_asked_wait() -> None:
    assert ProviderBusy("429", retry_after_s=4.0).retry_after_s == pytest.approx(4.0)
    assert ProviderBusy("529").retry_after_s is None
