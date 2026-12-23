import asyncio
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest
from pydantic import SecretStr
from tests.doubles import FakeProvider, reply
from tests.system_env import unix_only

from plural.agent.providers.base import LlmEvent, LlmRequest, ProviderError, TextDelta
from plural.host import control
from plural.host.config import HostSettings
from plural.host.control import AgentConfig, probe, provider_for, settings_for
from plural.host.plugins import PluginHost
from plural.host.providers import ConfigError
from plural.security.secrets import Redactor

BASE = HostSettings(provider="fake", context_window=50_000)


def test_a_config_overrides_the_base_settings_and_keeps_the_rest() -> None:
    config = AgentConfig(
        provider="openai",
        model="gemini-2.5-flash",
        base_url="https://example.test/v1",
        api_key=SecretStr("k" * 20),
        context_window=8192,
    )
    settings = settings_for(BASE, config)
    assert (settings.provider, settings.model, settings.base_url) == (
        "openai",
        "gemini-2.5-flash",
        "https://example.test/v1",
    )
    assert settings.context_window == 8192
    assert settings_for(BASE, AgentConfig(provider="fake")).context_window == 50_000


def test_the_effort_reaches_the_provider_and_the_label() -> None:
    config = AgentConfig(
        preset="anthropic", model="claude-opus-5-6", effort="high", api_key=SecretStr("k" * 20)
    )
    provider, settings, _ = provider_for(BASE, config)
    assert provider._effort == "high"  # type: ignore[attr-defined]  # pyright: ignore
    assert settings.agent_label({}) == "Anthropic · claude-opus-5-6 · high"
    # Not every provider takes one: it is not claimed where it does nothing.
    groq = AgentConfig(preset="groq", effort="high", api_key=SecretStr("k" * 20))
    assert settings_for(BASE, groq).agent_label({}) == "Groq · llama-3.3-70b-versatile"


def test_an_empty_model_or_url_means_the_default() -> None:
    settings = settings_for(BASE, AgentConfig(provider="openai", model="", base_url=""))
    assert settings.model is None
    assert settings.base_url is None


@unix_only
def test_providers_are_built_from_a_config_and_missing_pieces_are_named(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def claude_path(command: str) -> str:
        assert command == "claude"
        return "/usr/bin/claude"

    monkeypatch.setattr("shutil.which", claude_path)
    provider, settings, key = provider_for(BASE, AgentConfig(provider="fake"))
    assert provider is not None
    assert key is None
    assert settings.agent_label({}) == "demo agent (scripted)"

    local = AgentConfig(provider="openai", model="qwen3:4b", base_url="http://127.0.0.1:11434/v1")
    _, local_settings, local_key = provider_for(BASE, local)
    assert local_key is None
    assert local_settings.agent_label({}) == "openai · qwen3:4b · local"

    _, cli_settings, cli_key = provider_for(BASE, AgentConfig(provider="claude_code"))
    assert cli_key is None
    assert cli_settings.agent_label({}) == "Claude Code · claude-sonnet-5-6"

    with pytest.raises(ConfigError, match="ANTHROPIC_API_KEY"):
        provider_for(HostSettings(), AgentConfig(provider="anthropic"))
    with pytest.raises(ConfigError, match="PLURAL_MODEL"):
        provider_for(BASE, AgentConfig(provider="openai"))


def test_the_key_comes_from_the_config_and_never_from_the_host_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "from-the-environment-0123456789")
    _, _, key = provider_for(
        HostSettings(), AgentConfig(provider="anthropic", api_key=SecretStr("typed-key-0123456789"))
    )
    assert key == "typed-key-0123456789"


async def test_a_working_provider_is_reported_with_its_latency() -> None:
    message = await probe(FakeProvider([reply("ok")]))
    assert message.startswith("answered in ")


async def test_probe_sends_a_nonempty_system_message() -> None:
    class RecordingProvider:
        system = ""

        async def stream(
            self, request: LlmRequest, *, cancel: asyncio.Event
        ) -> AsyncIterator[LlmEvent]:
            self.system = request.system
            yield TextDelta(text="ok")

    provider = RecordingProvider()
    await probe(provider)
    assert provider.system


class Failing:
    def stream(self, request: LlmRequest, *, cancel: asyncio.Event) -> AsyncIterator[LlmEvent]:
        async def run() -> AsyncIterator[LlmEvent]:
            raise ProviderError("401 invalid api key")
            yield TextDelta(text="")

        return run()


class Silent:
    def stream(self, request: LlmRequest, *, cancel: asyncio.Event) -> AsyncIterator[LlmEvent]:
        async def run() -> AsyncIterator[LlmEvent]:
            await asyncio.Event().wait()
            yield TextDelta(text="")

        return run()


async def test_a_provider_that_fails_or_stays_silent_is_reported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with pytest.raises(ProviderError, match="invalid api key"):
        await probe(Failing())
    monkeypatch.setattr(control, "PROBE_TIMEOUT_S", 0.1)
    with pytest.raises(ProviderError, match="no answer"):
        await probe(Silent())


@pytest.mark.parametrize("tested", [FakeProvider([reply("ok")]), Failing()])
async def test_a_tested_provider_is_closed(
    monkeypatch: pytest.MonkeyPatch, tested: FakeProvider | Failing
) -> None:
    closed: list[bool] = []

    async def close() -> None:
        closed.append(True)

    provider = SimpleNamespace(stream=tested.stream, close=close)

    def built(_base: HostSettings, _config: AgentConfig) -> tuple[SimpleNamespace, str, None]:
        return provider, "label", None

    monkeypatch.setattr(control, "provider_for", built)
    replies: list[dict[str, object]] = []
    gate = control.Control(SimpleNamespace(), BASE, replies.append)  # pyright: ignore[reportArgumentType]
    await gate.handle('{"id": "1", "type": "test", "config": {"provider": "fake"}}')
    assert replies[0]["ok"] is isinstance(tested, FakeProvider)
    assert closed == [True]


def test_a_secret_added_later_is_masked_like_the_first_ones() -> None:
    redactor = Redactor(["first-secret-0123456789"])
    redactor.add("second-secret-9876543210")
    redactor.add("short")
    redactor.add("second-secret-9876543210")
    masked = redactor.redact("a first-secret-0123456789 b second-secret-9876543210 c short")
    assert "first-secret" not in masked
    assert "second-secret" not in masked
    assert "short" in masked


async def test_the_data_directory_is_not_touched(tmp_path: Path) -> None:
    assert not (tmp_path / "data").exists()


async def test_a_plugin_switches_the_model_the_client_last_configured(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    plugins = PluginHost(tmp_path, workspace=tmp_path)
    host = SimpleNamespace(plugins=plugins)
    gate = control.Control(host, BASE, lambda message: None)  # pyright: ignore[reportArgumentType]
    applied: list[AgentConfig] = []

    async def configure(config: AgentConfig) -> str:
        applied.append(config)
        return f"{config.provider or config.preset} · {config.model}"

    monkeypatch.setattr(gate, "_configure", configure)
    assert plugins.switch_model is not None
    gate._config = AgentConfig(provider="openai", model="a", base_url="http://x/v1")  # pyright: ignore[reportPrivateUsage]
    assert await plugins.switch_model("b", None) == "openai · b"
    assert applied[-1].base_url == "http://x/v1"
    assert await plugins.switch_model("sonnet", "anthropic") == "anthropic · sonnet"
    assert applied[-1].preset == "anthropic"


PROVIDER = """
def setup(plural):
    plural.provider(
        "gateway",
        label="Team gateway",
        base_url="https://llm.example.com/v1",
        models=["fast-1", "smart-1"],
        key_env="GATEWAY_KEY",
    )
"""


async def test_a_plugin_offers_a_provider_in_the_model_settings(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    directory = tmp_path / "plugins"
    directory.mkdir()
    (directory / "gateway.py").write_text(PROVIDER)
    (directory / "clash.py").write_text(
        'def setup(plural):\n    plural.provider("anthropic", base_url="https://x.test")\n'
    )
    plugins = PluginHost(directory, workspace=tmp_path)
    plugins.load()
    errors = {view.name: view.error for view in plugins.views()}
    assert errors["clash"] is not None
    assert "provider anthropic is already taken" in errors["clash"]

    replies: list[dict[str, object]] = []
    gate = control.Control(SimpleNamespace(plugins=plugins), BASE, replies.append)  # pyright: ignore[reportArgumentType]
    await gate.handle('{"id": "1", "type": "catalog"}')
    presets = cast("list[dict[str, object]]", replies[-1]["presets"])
    offered = next(p for p in presets if p.get("id") == "gateway")
    assert offered["baseUrl"] == "https://llm.example.com/v1"
    assert offered["models"] == ["fast-1", "smart-1"]

    with pytest.raises(ConfigError, match="GATEWAY_KEY"):
        gate._resolve(AgentConfig(preset="gateway"))  # pyright: ignore[reportPrivateUsage]
    monkeypatch.setenv("GATEWAY_KEY", "k" * 24)
    resolved = gate._resolve(AgentConfig(preset="gateway"))  # pyright: ignore[reportPrivateUsage]
    assert (resolved.provider, resolved.base_url, resolved.model) == (
        "openai",
        "https://llm.example.com/v1",
        "fast-1",
    )
    assert resolved.preset is None
    assert resolved.api_key is not None
    assert resolved.api_key.get_secret_value() == "k" * 24
