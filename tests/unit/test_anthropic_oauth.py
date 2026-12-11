import asyncio
import json
import time
from email.message import Message
from pathlib import Path
from typing import cast
from urllib.error import HTTPError, URLError
from urllib.request import Request

import pytest

from plural.agent.providers.api.anthropic import oauth as anthropic_oauth
from plural.agent.providers.api.anthropic.oauth import (
    AnthropicOAuthProvider,
    OAuthCredentials,
    load_credentials,
    save_credentials,
)
from plural.agent.providers.base import ProviderError
from plural.host.config import HostSettings
from plural.host.control import AgentConfig, provider_for
from plural.host.providers import build_provider, provider_secrets
from plural.security.secrets import Redactor


def test_oauth_provider_requires_a_saved_login(tmp_path: Path) -> None:
    settings = HostSettings(provider="anthropic_oauth", data_dir=tmp_path)
    with pytest.raises(ProviderError, match="sign in again"):
        build_provider(settings, None)

    credentials = OAuthCredentials(
        access="access-123", refresh="refresh-123", expires=time.time() + 3600
    )
    path = tmp_path / "anthropic-oauth.json"
    save_credentials(path, credentials)
    assert path.stat().st_mode & 0o777 == 0o600
    assert isinstance(build_provider(settings, None), AnthropicOAuthProvider)
    selected, configured, key = provider_for(settings, AgentConfig(provider="anthropic_oauth"))
    assert isinstance(selected, AnthropicOAuthProvider)
    assert configured.provider == "anthropic_oauth"
    assert key is None
    assert settings.agent_label({}) == "Claude OAuth · claude-haiku-4-5"
    assert load_credentials(path) == credentials
    redactor = Redactor(provider_secrets(settings, None))
    assert "access-123" not in redactor.redact("access-123 refresh-123")
    assert "refresh-123" not in redactor.redact("access-123 refresh-123")


async def test_expired_oauth_token_is_refreshed_and_saved(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "anthropic-oauth.json"
    save_credentials(path, OAuthCredentials(access="old", refresh="refresh-old", expires=1))
    calls: list[str] = []

    def refresh(value: str) -> OAuthCredentials:
        calls.append(value)
        return OAuthCredentials(access="new", refresh="refresh-new", expires=time.time() + 3600)

    monkeypatch.setattr(anthropic_oauth, "_refresh", refresh)
    provider = AnthropicOAuthProvider(
        credentials_path=path, model="claude-sonnet-5-5", max_tokens=100, effort=None
    )
    first = provider.token()  # pyright: ignore[reportPrivateUsage]
    second = provider.token()  # pyright: ignore[reportPrivateUsage]
    assert await asyncio.gather(first, second) == ["new", "new"]
    assert calls == ["refresh-old"]
    assert json.loads(path.read_text())["refresh"] == "refresh-new"


async def test_two_rooms_renew_one_login_once_and_a_cancelled_run_does_not_lose_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "anthropic-oauth.json"
    save_credentials(path, OAuthCredentials(access="old", refresh="refresh-old", expires=1))
    calls: list[str] = []

    def refresh(value: str) -> OAuthCredentials:
        calls.append(value)
        time.sleep(0.2)
        return OAuthCredentials(access="new", refresh="refresh-new", expires=time.time() + 3600)

    monkeypatch.setattr(anthropic_oauth, "_refresh", refresh)
    # Two providers share no asyncio lock, as two rooms' processes do not.
    stopped, other = (
        AnthropicOAuthProvider(
            credentials_path=path, model="claude-sonnet-5-5", max_tokens=100, effort=None
        )
        for _ in range(2)
    )
    run = asyncio.create_task(stopped.token())
    async with asyncio.timeout(5):
        while not calls:
            await asyncio.sleep(0.01)
    run.cancel()
    assert await other.token() == "new"
    assert calls == ["refresh-old"]
    assert load_credentials(path).refresh == "refresh-new"


class _Answer:
    def __init__(self, body: dict[str, object]) -> None:
        self._body = json.dumps(body).encode()

    def __enter__(self) -> "_Answer":
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def read(self, *_: object) -> bytes:
        return self._body


def test_the_refresh_names_itself_to_the_token_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    """The endpoint's edge answers 403 to urllib's own name before it reads the request."""
    sent: list[Request] = []

    def answer(request: Request, **_: object) -> _Answer:
        sent.append(request)
        return _Answer({"access_token": "new", "refresh_token": "next", "expires_in": 3600})

    monkeypatch.setattr(anthropic_oauth, "urlopen", answer)

    renewed = anthropic_oauth._refresh("old")  # pyright: ignore[reportPrivateUsage]

    assert (renewed.access, renewed.refresh) == ("new", "next")
    agent = sent[0].get_header("User-agent")
    assert agent is not None
    assert agent.startswith("plural-agent/")
    assert "Python-urllib" not in agent
    assert json.loads(cast(bytes, sent[0].data))["refresh_token"] == "old"


@pytest.mark.parametrize(
    ("status", "said"),
    [
        (400, "expired; sign in again"),
        (401, "expired; sign in again"),
        (403, "HTTP 403"),
        (503, "HTTP 503"),
    ],
)
def test_only_a_refused_login_is_called_expired(
    monkeypatch: pytest.MonkeyPatch, status: int, said: str
) -> None:
    def refuse(request: Request, **_: object) -> _Answer:
        raise HTTPError(request.full_url, status, "no", Message(), None)

    monkeypatch.setattr(anthropic_oauth, "urlopen", refuse)

    with pytest.raises(ProviderError, match=said) as raised:
        anthropic_oauth._refresh("secret-refresh")  # pyright: ignore[reportPrivateUsage]
    assert "secret-refresh" not in str(raised.value)


def test_a_network_failure_is_not_called_an_expired_login(monkeypatch: pytest.MonkeyPatch) -> None:
    def down(request: Request, **_: object) -> _Answer:
        raise URLError("no route")

    monkeypatch.setattr(anthropic_oauth, "urlopen", down)

    with pytest.raises(ProviderError, match="could not be reached"):
        anthropic_oauth._refresh("old")  # pyright: ignore[reportPrivateUsage]
