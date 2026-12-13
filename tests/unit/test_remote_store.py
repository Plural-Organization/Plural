"""The computer's list of devices with host rights (ADR 0039)."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

from plural.daemon.remote.store import WEB_DEVICE_TTL, RemoteStore

NOW = datetime(2026, 12, 13, tzinfo=UTC)


def test_a_browser_lapses_and_a_computer_does_not(tmp_path: Path) -> None:
    store = RemoteStore(tmp_path, clock=lambda: NOW)
    store.add_device("web", "iPhone")
    store.add_device("box", "Laptop", kind="computer")
    web, box = store.load().device("web"), store.load().device("box")
    assert web is not None
    assert box is not None
    assert web.expires_at == NOW + WEB_DEVICE_TTL
    assert web.valid(NOW + WEB_DEVICE_TTL - timedelta(seconds=1))
    assert not web.valid(NOW + WEB_DEVICE_TTL)
    assert box.expires_at is None
    assert box.valid(NOW + timedelta(days=3650))


def test_a_device_paired_before_expiry_existed_gets_its_days_once(tmp_path: Path) -> None:
    (tmp_path / "remote").mkdir()
    old = {"key": "web", "name": "iPhone", "added_at": "2026-01-01T00:00:00Z"}
    (tmp_path / "remote" / "state.json").write_text(json.dumps({"devices": [old]}))
    RemoteStore(tmp_path, clock=lambda: NOW).date_devices()
    RemoteStore(tmp_path, clock=lambda: NOW + timedelta(days=9)).date_devices()
    device = RemoteStore(tmp_path).load().device("web")
    assert device is not None
    assert device.expires_at == NOW + WEB_DEVICE_TTL


def test_using_a_device_is_written_down(tmp_path: Path) -> None:
    store = RemoteStore(tmp_path, clock=lambda: NOW)
    store.add_device("web", "iPhone")
    before = store.changed_at()
    store.seen("web")
    device = store.load().device("web")
    assert device is not None
    assert device.last_seen == NOW
    assert store.changed_at() is not None
    assert before is not None
