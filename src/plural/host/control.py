import asyncio
import json
import os
import sys
import threading
import time
from collections.abc import Callable, Coroutine
from typing import Any, BinaryIO, Final, Literal

import structlog
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

from plural.agent.providers.base import (
    Effort,
    LlmMessage,
    LLMProvider,
    LlmRequest,
    ProviderError,
    Stop,
    TextDelta,
)
from plural.agent.providers.catalog import PRESETS
from plural.agent.providers.cli.codex import CodexCliProvider
from plural.agent.providers.preset import Adapter, Preset
from plural.core.errors import DomainError
from plural.host.account_gate import AccountRequired, ensure_signed_in
from plural.host.bootstrap import Host, build_web_search
from plural.host.config import DEFAULT_RELAY_URL, HostSettings, preset_values
from plural.host.extras import (
    EXTRAS,
    LABELS,
    Extra,
    InstallError,
    extra_for,
    install,
    is_installed,
)
from plural.host.inbox import Reconfigure
from plural.host.plugins import PluginError
from plural.host.providers import ConfigError, build_provider, provider_secrets, resolve_api_key
from plural.host.routing import build_helper
from plural.host.tools import Tool, ToolInstallError, inventory, tool_for
from plural.host.tools import install as install_tool

log = structlog.get_logger(__name__)

PROBE_TIMEOUT_S: Final = 30.0
PROBE_PROMPT: Final = "Reply with the single word ok."
MAX_LINE_BYTES: Final = 64 * 1024


class AgentConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="ignore")

    preset: str | None = Field(default=None, max_length=64)
    provider: Adapter | None = None
    provider_name: str | None = Field(default=None, max_length=64)
    model: str | None = None
    base_url: str | None = None
    api_key: SecretStr | None = None
    context_window: int | None = Field(default=None, gt=0)
    fast_model: str | None = Field(default=None, max_length=200)
    effort: Effort | None = None


class Request(BaseModel):
    model_config = ConfigDict(frozen=True, extra="ignore")

    id: str
    type: Literal["configure", "test", "catalog", "install", "relay_on", "relay_off"]
    config: AgentConfig | None = None
    extra: Extra | None = None
    tool: Tool | None = None
    # For `relay_on`; None is the one the host was started with, else the Plural relay.
    relay: str | None = None


Reply = Callable[[dict[str, object]], None]


def settings_for(base: HostSettings, config: AgentConfig) -> HostSettings:
    try:
        catalog = preset_values(
            config.preset, model=config.model or None, base_url=config.base_url or None
        )
    except ValueError as error:
        raise ConfigError(str(error)) from None
    provider = catalog.get("provider") or config.provider
    if provider is None:
        raise ConfigError("choose a provider")
    return base.model_copy(
        update={
            "preset": config.preset,
            "provider": provider,
            "model": catalog.get("model") or config.model or None,
            "base_url": catalog.get("base_url") or config.base_url or None,
            "api_key": config.api_key,
            "context_window": config.context_window or base.context_window,
            "effort": config.effort or base.effort,
            "fast_model": config.fast_model
            if config.fast_model not in (None, "", "off")
            else base.fast_model,
            "fast_provider": None
            if config.fast_model not in (None, "", "off")
            else base.fast_provider,
        }
    )


def provider_for(
    base: HostSettings, config: AgentConfig
) -> tuple[LLMProvider, HostSettings, str | None]:
    settings = settings_for(base, config)
    key = resolve_api_key(settings, {})
    return build_provider(settings, key), settings, key


async def probe(provider: LLMProvider) -> str:
    request = LlmRequest(
        system="You are a coding assistant.",
        messages=(LlmMessage(role="user", content=PROBE_PROMPT),),
    )
    started = time.monotonic()
    cancel = asyncio.Event()

    async def consume() -> None:
        async for event in provider.stream(request, cancel=cancel):
            if isinstance(event, TextDelta | Stop):
                return

    try:
        await asyncio.wait_for(consume(), PROBE_TIMEOUT_S)
    except TimeoutError:
        raise ProviderError(f"no answer within {PROBE_TIMEOUT_S:g}s") from None
    return f"answered in {time.monotonic() - started:.1f}s"


class Control:
    def __init__(self, host: Host, base: HostSettings, reply: Reply) -> None:
        self._host = host
        self._base = base
        self._reply = reply
        # The agent's configuration the client last applied, for a plugin to switch its model.
        self._config: AgentConfig | None = None
        plugins = getattr(host, "plugins", None)
        if plugins is not None:
            plugins.switch_model = self._switch_model

    async def handle(self, line: str) -> None:
        request = self._parse(line)
        if request is None:
            return
        try:
            if request.type == "catalog":
                presets = [
                    {
                        **entry.to_json(),
                        "extra": extra_for(entry.adapter),
                        "tool": tool_for(entry.adapter),
                    }
                    for entry in (*PRESETS, *self._plugin_presets())
                ]
                extras = [
                    {"id": extra, "label": LABELS[extra], "installed": is_installed(extra)}
                    for extra in EXTRAS
                ]
                self._reply(
                    {
                        "type": "result",
                        "id": request.id,
                        "ok": True,
                        "presets": presets,
                        "extras": extras,
                        "tools": inventory(),
                    }
                )
                return
            if request.type == "install":
                if request.tool is not None:
                    await install_tool(request.tool)
                elif request.extra is not None:
                    await install(request.extra)
                else:
                    raise ConfigError("install needs an extra or a tool")
                self._reply({"type": "result", "id": request.id, "ok": True})
                return
            if request.type in ("relay_on", "relay_off"):
                await self._switch_relay(request)
                return
            if request.config is None:
                raise ConfigError(f"{request.type} needs a config")
            if request.type == "test":
                provider, _, _ = provider_for(self._base, self._resolve(request.config))
                try:
                    message = await probe(provider)
                finally:
                    # Some keep a process or a folder until they are closed.
                    close = getattr(provider, "close", None)
                    if close is not None:
                        await close()
                self._reply({"type": "result", "id": request.id, "ok": True, "message": message})
            else:
                label = await self._configure(request.config)
                self._reply({"type": "result", "id": request.id, "ok": True, "agent": label})
        except (
            AccountRequired,
            ConfigError,
            ProviderError,
            DomainError,
            InstallError,
            ToolInstallError,
        ) as error:
            self._reply({"type": "result", "id": request.id, "ok": False, "error": str(error)})
        except Exception:
            log.exception("control.failed", request=request.type)
            self._reply(
                {"type": "result", "id": request.id, "ok": False, "error": "internal error"}
            )

    async def _switch_relay(self, request: Request) -> None:
        if request.type == "relay_on":
            relay = request.relay or self._base.relay_url or DEFAULT_RELAY_URL
            await ensure_signed_in(self._base.model_copy(update={"relay_url": relay}))
            await self._host.go_online(relay)
        else:
            await self._host.go_offline()
        self._reply(
            {
                "type": "result",
                "id": request.id,
                "ok": True,
                "host_link": self._host.host_link,
                "guest_link": self._host.room_link.link,
            }
        )

    async def _switch_model(self, model: str, preset: str | None) -> str:
        """A plugin's model switch: the configuration the client last applied, with this model,
        or this provider preset's with its own key."""
        if preset is not None:
            config = AgentConfig(preset=preset, model=model)
        elif self._config is not None:
            config = self._config.model_copy(update={"model": model})
        else:
            config = AgentConfig(model=model)
        try:
            return await self._configure(config)
        except (ConfigError, ProviderError, DomainError) as error:
            raise PluginError(str(error)) from error

    def _plugin_presets(self) -> tuple[Preset, ...]:
        plugins = getattr(self._host, "plugins", None)
        return plugins.providers() if plugins is not None else ()

    def _resolve(self, config: AgentConfig) -> AgentConfig:
        """A plugin's provider as the adapter, address and key it stands for."""
        preset = next((p for p in self._plugin_presets() if p.id == config.preset), None)
        if preset is None:
            return config
        key = config.api_key
        if key is None and preset.key_env:
            found = os.environ.get(preset.key_env[0])
            if not found:
                raise ConfigError(f"{preset.label} needs its key in {preset.key_env[0]}")
            key = SecretStr(found)
        return config.model_copy(
            update={
                "preset": None,
                "provider": preset.adapter,
                "provider_name": preset.label,
                "base_url": preset.base_url,
                "api_key": key,
                "model": config.model or (preset.models[0] if preset.models else None),
            }
        )

    async def _configure(self, config: AgentConfig) -> str:
        provider, settings, key = provider_for(self._base, self._resolve(config))
        if isinstance(provider, CodexCliProvider):
            await provider.check_available()
        searcher = build_web_search(settings, key, provider)
        done: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        label = (
            settings.with_effort(f"{config.provider_name} · {settings.model or 'default'}")
            if config.provider_name and settings.provider != "fake"
            else settings.agent_label({})
        )
        helper = None if config.fast_model == "off" else build_helper(settings)
        self._host.inbox.put(
            Reconfigure(
                provider=provider,
                label=label,
                context_window=settings.context_window,
                secrets=(*provider_secrets(settings, key), *(helper.secrets if helper else ())),
                reply=done,
                helper=helper.provider if helper else None,
                helper_label=helper.label if helper else "",
            )
        )
        await done
        self._config = config
        if self._host.web_search is not None:
            self._host.web_search.use(searcher)
        return label

    def _parse(self, line: str) -> Request | None:
        if len(line) > MAX_LINE_BYTES:
            log.warning("control.too_long")
            return None
        try:
            return Request.model_validate(json.loads(line))
        except (json.JSONDecodeError, ValidationError):
            log.warning("control.invalid")
            return None


async def stream_of(
    source: BinaryIO, *, limit: int, threaded: bool | None = None
) -> asyncio.StreamReader:
    """What arrives on the host's standard input, as a stream the loop can wait on.

    Elsewhere the loop watches the pipe itself. On Windows it cannot: the loop there waits only
    on pipes opened for it, and the one a parent hands a child is not. So a thread reads the
    pipe and hands each piece to the loop, and its end as the stream's end, which is how the
    host learns that its parent is gone."""
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=limit)
    if not (sys.platform == "win32" if threaded is None else threaded):
        await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), source)
        return reader
    # One read call at a time, so a line is handed on as soon as it arrives.
    raw = getattr(source, "raw", source)

    def hand(deliver: Callable[..., None], *arguments: bytes) -> bool:
        try:
            loop.call_soon_threadsafe(deliver, *arguments)
        except RuntimeError:  # the loop is closed: the host is going down
            return False
        return True

    def pump() -> None:
        while True:
            try:
                piece = raw.read(64 * 1024)
            except (OSError, ValueError):
                piece = b""
            if not piece:
                hand(reader.feed_eof)
                return
            if not hand(reader.feed_data, piece):
                return

    threading.Thread(target=pump, name="stdin", daemon=True).start()
    return reader


async def read_lines(
    source: asyncio.StreamReader, handle: Callable[[str], Coroutine[Any, Any, None]]
) -> None:
    pending: set[asyncio.Task[None]] = set()
    while True:
        try:
            raw = await source.readline()
        except ValueError:
            log.warning("control.too_long")
            continue
        if not raw:
            break
        task: asyncio.Task[None] = asyncio.create_task(handle(raw.decode(errors="replace").strip()))
        pending.add(task)
        task.add_done_callback(pending.discard)
    for task in pending:
        task.cancel()
