"""Pointing real apps on one computer at the fake hub (`python -m plural.fake_hub`)."""

from datetime import UTC, datetime
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from plural.fake_hub import create_app
from plural.fake_hub.local import for_browser, link_computer
from plural.host.account import AccountStore
from plural.security.entitlement import KEY_PATH, EntitlementVerifier

PAGE = "http://localhost:5733"


def test_a_computer_signed_in_elsewhere_is_left_alone(tmp_path: Path) -> None:
    link_computer(tmp_path, "http://127.0.0.1:8790")
    link_computer(tmp_path, "http://127.0.0.1:8790", "a_mem")  # a restart, as another account
    held = AccountStore(tmp_path).load()
    assert held is not None
    assert held.email == "a_mem@example.com"
    with pytest.raises(ValueError, match="use another directory"):
        link_computer(tmp_path, "https://accounts.example")
    assert AccountStore(tmp_path).load() == held


def test_a_computer_signed_in_with_the_hubs_key_passes_a_checking_relay(tmp_path: Path) -> None:
    hub = create_app()
    link_computer(tmp_path, "http://127.0.0.1:8790", key=hub.state.hub.key)
    held = AccountStore(tmp_path).load()
    assert held is not None
    claims = EntitlementVerifier(hub.state.hub.key.public_key()).verify(
        held.certificate, now=datetime.now(UTC)
    )
    assert claims.account == "a_dev"


def test_only_a_page_from_a_named_origin_is_signed_in() -> None:
    client = TestClient(for_browser(create_app(), (PAGE,), "a_dev"))
    page = {"origin": PAGE}
    assert client.get("/me", headers=page).json()["id"] == "a_dev"
    made = client.post("/v1/orgs", headers=page, json={"name": "Acme"})
    assert made.status_code == 201
    assert made.headers["access-control-allow-origin"] == PAGE

    key = client.get(KEY_PATH).json()["key"]
    ticket = client.post("/tickets", headers=page).json()["ticket"]
    claims = EntitlementVerifier.from_b64(key).ticket(
        ticket, now=datetime.now(UTC), audience="daemon"
    )
    assert claims.account == "a_dev"

    for headers in ({}, {"origin": "http://evil.example"}):
        assert client.get("/v1/orgs", headers=headers).status_code == 401
        assert client.post("/tickets", headers=headers).status_code == 404


def test_each_origin_may_be_its_own_person() -> None:
    other = "http://localhost:5834"
    client = TestClient(for_browser(create_app(), (PAGE, other), "a_dev", {other: "a_mem"}))
    assert client.get("/me", headers={"origin": PAGE}).json()["id"] == "a_dev"
    assert client.get("/me", headers={"origin": other}).json()["id"] == "a_mem"
    key = client.get(KEY_PATH).json()["key"]
    ticket = client.post("/tickets", headers={"origin": other}).json()["ticket"]
    claims = EntitlementVerifier.from_b64(key).ticket(
        ticket, now=datetime.now(UTC), audience="daemon"
    )
    assert claims.account == "a_mem"
