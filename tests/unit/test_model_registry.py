import json
from datetime import date
from pathlib import Path

import httpx2
import pytest

from plural.agent.providers.cli import CLI_PROVIDERS
from plural.agent.providers.registry import Fetched, Model, Registry, offer, parse
from plural.host.config import HostSettings
from plural.host.providers import build_provider

TODAY = date(2026, 12, 22)


def entry(released: str, **more: object) -> dict[str, object]:
    return {
        "release_date": released,
        "tool_call": True,
        "modalities": {"output": ["text"]},
        "limit": {"context": 1_050_000, "input": 922_000, "output": 128_000},
        **more,
    }


def listing(**models: dict[str, object]) -> bytes:
    return json.dumps({"openai": {"models": models}, "nobody": {"models": {}}}).encode()


class Service:
    def __init__(self, *answers: Fetched | Exception) -> None:
        self.answers = list(answers)
        self.asked: list[str] = []

    async def __call__(self, etag: str) -> Fetched:
        self.asked.append(etag)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def test_only_known_vendors_and_sound_windows_are_kept() -> None:
    body = listing(good=entry("2026-12-01"), broken=entry("2026-12-01", limit={"context": 0}))
    assert parse(body, ["openai"]) == {"openai": {"good": Model(922_000, "2026-12-01", True)}}


def test_a_model_that_came_out_since_is_offered_after_the_default_and_called_new() -> None:
    models = {
        "opus-5-5": Model(1, "2026-09-22", True),
        "opus-5-6": Model(1, "2026-12-21", True),
        "opus-5-6-healthcare": Model(1, "2026-12-21", True),
        "opus-latest": Model(1, "2026-12-21", True),
        "painter-2": Model(1, "2026-12-21", False),
        "opus-5": Model(1, "2026-07-24", True),
    }
    found = offer(models, ("opus-5-5", "haiku-5-5"), TODAY)
    assert found.models == ("opus-5-5", "opus-5-6", "haiku-5-5")
    assert found.new == ("opus-5-6",)


def test_of_a_reseller_only_the_makers_already_picked_are_offered() -> None:
    models = {"openai/a": Model(1, "2026-12-21", True), "stranger/b": Model(1, "2026-12-21", True)}
    assert offer(models, ("openai/z",), TODAY).models == ("openai/z", "openai/a")


async def test_the_list_is_kept_for_the_sessions_after(tmp_path: Path) -> None:
    path = tmp_path / "models.json"
    service = Service(Fetched("tag", listing(new=entry("2026-12-21"))))
    assert await Registry(path, ["openai"], fetch=service).window("openai", "new") == 922_000
    later = Registry(path, ["openai"], fetch=Service())
    assert await later.window("openai", "new") == 922_000
    # A recent list that lacks a model is not asked for again and again.
    assert await later.window("openai", "typo") is None


async def test_without_a_network_nothing_breaks(tmp_path: Path) -> None:
    service = Service(httpx2.ConnectError("offline"))
    registry = Registry(tmp_path / "models.json", ["openai"], fetch=service)
    assert await registry.window("openai", "new") is None
    await registry.catch_up()  # tried a moment ago
    assert registry.offer("openai", ("a", "b")).models == ("a", "b")
    assert service.asked == [""]


async def test_a_broken_file_is_replaced(tmp_path: Path) -> None:
    path = tmp_path / "models.json"
    path.write_text('{"vendors": {"openai": {"x": {"size": 1}}}}')
    service = Service(Fetched("", listing(new=entry("2026-12-21"))))
    await Registry(path, ["openai"], fetch=service).catch_up()
    assert await Registry(path, ["openai"], enabled=False).window("openai", "new") == 922_000


async def test_turned_off_it_asks_nobody(tmp_path: Path) -> None:
    service = Service()
    registry = Registry(tmp_path / "models.json", ["openai"], enabled=False, fetch=service)
    await registry.catch_up()
    assert await registry.window("openai", "new") is None
    assert service.asked == []


def test_every_agent_app_takes_the_settings_the_host_builds_it_with(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def installed(_: str) -> str:
        return "/bin/echo"

    monkeypatch.setattr("plural.agent.providers.cli.base.find", installed)
    for adapter in CLI_PROVIDERS:
        settings = HostSettings.model_validate(
            {"provider": adapter, "data_dir": tmp_path, "effort": "high"}
        )
        build_provider(settings, None)
