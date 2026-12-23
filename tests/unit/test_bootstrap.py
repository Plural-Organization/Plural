import threading
from pathlib import Path

import pytest
from pydantic import SecretStr

from plural.agent.providers.api.anthropic.adapter import AnthropicProvider
from plural.agent.providers.api.openai_compat.adapter import OpenAIProvider
from plural.agent.providers.demo import DemoProvider
from plural.host import bootstrap
from plural.host.bootstrap import build_host
from plural.host.config import HostSettings
from plural.host.providers import ConfigError, build_provider, extra_missing, resolve_api_key


def test_explicit_key_wins_over_environment() -> None:
    settings = HostSettings(provider="anthropic", api_key=SecretStr("explicit"))
    assert resolve_api_key(settings, {"ANTHROPIC_API_KEY": "env"}) == "explicit"


def test_vendor_variable_is_used_for_its_provider_only() -> None:
    environ = {"ANTHROPIC_API_KEY": "a", "OPENAI_API_KEY": "o"}
    assert resolve_api_key(HostSettings(provider="anthropic"), environ) == "a"
    assert resolve_api_key(HostSettings(provider="openai"), environ) == "o"
    assert resolve_api_key(HostSettings(provider="fake"), environ) is None


def test_fake_provider_needs_no_key() -> None:
    assert isinstance(build_provider(HostSettings(provider="fake"), None), DemoProvider)


def test_anthropic_requires_key() -> None:
    with pytest.raises(ConfigError, match="ANTHROPIC_API_KEY"):
        build_provider(HostSettings(provider="anthropic"), None)
    assert isinstance(build_provider(HostSettings(provider="anthropic"), "k"), AnthropicProvider)


def test_openai_requires_model_and_key_unless_local() -> None:
    with pytest.raises(ConfigError, match="PLURAL_MODEL"):
        build_provider(HostSettings(provider="openai"), "k")
    with pytest.raises(ConfigError, match="OPENAI_API_KEY"):
        build_provider(HostSettings(provider="openai", model="gpt"), None)
    local = HostSettings(provider="openai", model="qwen", base_url="http://localhost:11434/v1")
    assert isinstance(build_provider(local, None), OpenAIProvider)


def test_the_provider_follows_the_keys_in_the_environment() -> None:
    assert HostSettings().resolved_provider({}) == "fake"
    assert HostSettings().resolved_provider({"ANTHROPIC_API_KEY": "a"}) == "anthropic"
    assert HostSettings().resolved_provider({"OPENAI_API_KEY": "o"}) == "openai"
    both = {"ANTHROPIC_API_KEY": "a", "OPENAI_API_KEY": "o"}
    assert HostSettings().resolved_provider(both) == "anthropic"
    local = HostSettings(base_url="http://localhost:11434/v1", model="qwen3:4b")
    assert local.resolved_provider({}) == "openai"
    assert HostSettings(provider="fake").resolved_provider(both) == "fake"


def test_the_agent_label_says_what_answers() -> None:
    assert HostSettings(provider="fake").agent_label({}) == "demo agent (scripted)"
    assert HostSettings(provider="anthropic").agent_label({}) == "anthropic · claude-opus-5-6"
    assert HostSettings(provider="openai", model="gpt-5").agent_label({}) == "openai · gpt-5"
    local = HostSettings(provider="openai", model="qwen3:4b", base_url="http://localhost:11434/v1")
    assert local.agent_label({}) == "openai · qwen3:4b · local"


async def test_a_missing_workspace_fails_before_the_session_is_created(tmp_path: Path) -> None:
    settings = HostSettings(
        provider="fake", workspace=tmp_path / "gone", data_dir=tmp_path / "data", room="r_test"
    )
    with pytest.raises(ConfigError, match="does not exist"):
        await build_host(settings)
    assert not (tmp_path / "data" / "sessions" / "r_test.db").exists()


async def test_a_damaged_session_says_so_and_lets_go_of_its_file(tmp_path: Path) -> None:
    database = tmp_path / "data" / "sessions" / "r_test.db"
    database.parent.mkdir(parents=True)
    database.write_bytes(b"not a database, whatever it was" * 40)
    settings = HostSettings(
        provider="fake", workspace=tmp_path, data_dir=tmp_path / "data", room="r_test"
    )
    before = threading.enumerate()
    # Twice: the lock on the session is free again after the first try.
    for _ in range(2):
        with pytest.raises(
            ConfigError, match=r"r_test\.db cannot be opened: file is not a database"
        ):
            await build_host(settings)
    # A connection's thread left behind would keep the host's process from ever ending.
    left = [thread.name for thread in threading.enumerate() if thread not in before]
    assert [name for name in left if not name.startswith("asyncio_")] == []


@pytest.mark.parametrize("given", [None, "project"])
async def test_the_agent_keeps_the_notes_of_the_project_it_was_told(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, given: str | None
) -> None:
    kept: list[Path] = []

    class Stop(Exception): ...

    def memory(root: Path) -> None:
        kept.append(root)
        raise Stop

    monkeypatch.setattr(bootstrap, "ProjectMemory", memory)
    settings = HostSettings(
        provider="fake",
        workspace=tmp_path,
        notes_in=None if given is None else tmp_path / given,
        data_dir=tmp_path / "data",
    )
    with pytest.raises(Stop):
        await build_host(settings)
    assert [root.resolve() for root in kept] == [(tmp_path / (given or "")).resolve()]


def test_a_missing_sdk_becomes_an_install_hint() -> None:
    with pytest.raises(ConfigError, match=r"plural-agent\[anthropic\]"):
        extra_missing("anthropic", ModuleNotFoundError(name="anthropic.types"))


def test_any_other_missing_module_is_not_hidden() -> None:
    with pytest.raises(ModuleNotFoundError):
        extra_missing("anthropic", ModuleNotFoundError(name="some_other_package"))
