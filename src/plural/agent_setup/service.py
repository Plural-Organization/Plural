"""What each provider still needs, the agent a computer is set to, and a connection test."""

import asyncio
import os
from collections.abc import Mapping
from enum import StrEnum
from pathlib import Path
from typing import Final, Literal

from pydantic import BaseModel, ConfigDict, SecretStr
from pydantic.alias_generators import to_camel

from plural.agent.providers.base import ProviderError
from plural.agent.providers.catalog import PRESETS, Preset, preset, registry
from plural.agent.providers.cli import CLI_PROVIDERS, codex
from plural.agent.providers.registry import Offer
from plural.agent_setup import probes
from plural.agent_setup.store import (
    ANY_ADDRESS,
    DEFAULT_PRESET,
    AgentSetupError,
    AgentStore,
    Choice,
)
from plural.host import extras, tools
from plural.host.config import HostSettings
from plural.host.control import AgentConfig, probe, provider_for
from plural.host.providers import ConfigError
from plural.security.programs import find

LAST_CHARS: Final = 4
LAST_CHARS_MIN_KEY: Final = 20


class State(StrEnum):
    READY = "ready"
    NEEDS_KEY = "needs_key"
    NEEDS_INSTALL = "needs_install"  # a CLI
    NEEDS_SDK = "needs_sdk"  # an optional Python extra of plural-agent
    NEEDS_SIGN_IN = "needs_sign_in"
    NEEDS_SERVER = "needs_server"  # a local model server that is not running


class View(BaseModel):
    """What a client is told. camelCase on the wire, as the catalog always was."""

    model_config = ConfigDict(frozen=True, alias_generator=to_camel, populate_by_name=True)


class Readiness(View):
    state: State
    detail: str = ""
    command: str | None = None  # what to run in a terminal to fix it


class KeyFacts(View):
    set: bool
    source: Literal["saved", "environment"] | None = None
    last4: str | None = None


class PresetView(View):
    id: str
    label: str
    provider: str
    base_url: str
    needs_key: bool
    editable_url: bool
    context_window: bool
    models: tuple[str, ...]
    # Those of them that came out in the last weeks.
    new_models: tuple[str, ...] = ()
    efforts: tuple[str, ...]
    hint: str
    connection: str
    key_env: tuple[str, ...]
    extra: str | None
    tool: str | None
    readiness: Readiness
    key: KeyFacts
    saved: Choice | None


class LocalView(View):
    name: str
    preset: str
    base_url: str
    models: tuple[str, ...]


class Catalog(View):
    presets: tuple[PresetView, ...]
    current: Choice
    local: tuple[LocalView, ...]
    tools: tuple[dict[str, object], ...]


READY: Final = Readiness(state=State.READY)


def key_source(
    entry: Preset, store: AgentStore, environ: Mapping[str, str]
) -> tuple[str, str] | None:
    """Where a provider's key comes from, and the key. The saved key comes first."""
    saved = store.key(entry.id)
    if saved:
        return "saved", saved
    for name in entry.key_env:
        if environ.get(name):
            return "environment", environ[name]
    return None


def _unsure(login: str) -> Readiness:
    """Installed, but whether it is signed in cannot be told."""
    return Readiness(state=State.READY, detail=f"If it answers with a sign-in error: {login}")


def readiness_of(
    entry: Preset,
    store: AgentStore,
    directory: Path,
    environ: Mapping[str, str],
    signed_in: Mapping[str, bool | None],
    servers: frozenset[str] = frozenset(),
) -> Readiness:
    adapter = entry.adapter
    if adapter == "fake":
        return READY
    if entry.id == "ollama" and "ollama" not in servers:
        if find("ollama") is None:
            return Readiness(
                state=State.NEEDS_INSTALL,
                detail="Ollama is not installed",
                command="https://ollama.com/download",
            )
        return Readiness(
            state=State.NEEDS_SERVER, detail="Ollama is not running", command="ollama serve"
        )
    tool = tools.tool_for(adapter)
    if tool is not None:
        spec = next(spec for spec in tools.SPECS if spec.id == tool)
        if not tools.is_installed(tool):
            return Readiness(
                state=State.NEEDS_INSTALL,
                detail=f"{spec.label} is not installed",
                command=tools.manual_command(tool),
            )
        if signed_in.get(tool) is False:
            return Readiness(
                state=State.NEEDS_SIGN_IN,
                detail=f"{spec.label} is not signed in",
                command=spec.login,
            )
        if signed_in.get(tool) is None:
            return _unsure(spec.login)
        return READY
    cli = CLI_PROVIDERS.get(adapter)
    if cli is not None:
        if find(cli.binary) is None:
            return Readiness(
                state=State.NEEDS_INSTALL,
                detail=f"{cli.label} is not installed",
                command=cli.install,
            )
        return _unsure(cli.login)
    extra = extras.extra_for(adapter)
    if extra is not None and not extras.is_installed(extra):
        return Readiness(
            state=State.NEEDS_SDK, detail=extras.LABELS[extra], command=extras.hint(extra)
        )
    if entry.needs_key and key_source(entry, store, environ) is None:
        return Readiness(state=State.NEEDS_KEY, detail=f"{entry.label} needs an API key")
    return READY


def config_for(entry: Preset, choice: Choice, key: str | None) -> AgentConfig:
    """The host's `configure` request for a choice, or why it cannot be one yet."""
    if entry.needs_key and not key:
        raise AgentSetupError(f"{entry.label} needs an API key")
    window = choice.context_window.strip()
    context = int(window) if window.isdecimal() and int(window) > 0 else None
    if entry.context_window and window and context is None:
        raise AgentSetupError("the context window must be a whole number of tokens")
    model = choice.model.strip() or (entry.models[0] if entry.models else None)
    endpoint = (
        (choice.base_url.strip() or entry.base_url or None)
        if entry.editable_url
        else (entry.base_url or None)
    )
    if entry.adapter in ("openai", "codex_cli") and model is None:
        raise AgentSetupError("choose a model")
    if entry.adapter == "openai" and entry.editable_url and endpoint is None:
        raise AgentSetupError("enter the endpoint address")
    return AgentConfig(
        preset=entry.id,
        provider=entry.adapter,
        provider_name=entry.label,
        model=model,
        base_url=endpoint,
        api_key=SecretStr(key) if key else None,
        context_window=context if entry.context_window else None,
        fast_model=choice.fast_model,
        effort=choice.effort if choice.effort and choice.effort in entry.efforts else None,
    )


def _known(provider_id: str) -> Preset:
    entry = preset(provider_id)
    if entry is None:
        raise AgentSetupError(f"unknown provider {provider_id!r}")
    return entry


class AgentSetup:
    """The one place that knows how this computer's agent is set up. Never returns a secret."""

    def __init__(self, directory: Path, environ: Mapping[str, str] | None = None) -> None:
        self._directory = directory
        self._store = AgentStore(directory)
        self._environ = os.environ if environ is None else environ
        self._registry = registry(directory, enabled=HostSettings().model_registry)

    def current(self) -> Choice:
        """The agent sessions run on: the one picked, else the first agent app installed here (in
        the catalog's order, Claude Code first), else the demo agent."""
        chosen = self._store.chosen()
        if chosen is not None:
            return chosen
        path = self._environ.get("PATH", "")
        for adapter, cli in CLI_PROVIDERS.items():
            if find(cli.binary, path=path) is not None:
                return self._store.saved(adapter) or Choice(preset=adapter)
        return Choice(preset=DEFAULT_PRESET)

    @property
    def store(self) -> AgentStore:
        return self._store

    def _key_facts(self, entry: Preset) -> KeyFacts:
        found = key_source(entry, self._store, self._environ)
        if found is None:
            return KeyFacts(set=False)
        source, key = found
        last = key[-LAST_CHARS:] if source == "saved" and len(key) >= LAST_CHARS_MIN_KEY else None
        return KeyFacts(
            set=True, source="saved" if source == "saved" else "environment", last4=last
        )

    def _offer(self, entry: Preset) -> Offer:
        picked = entry.models
        if entry.id == codex.CodexCliProvider.adapter:
            # Codex keeps a list of its own, of what this account may use.
            picked = tuple(dict.fromkeys((*picked[:1], *codex.catalog_models(), *picked[1:])))
        if not entry.vendor or not entry.offers_new:
            return Offer(picked, ())
        return self._registry.offer(entry.vendor, picked)

    async def catalog(self) -> Catalog:
        claude_in, codex_in, local, _ = await asyncio.gather(
            probes.claude_signed_in(),
            probes.codex_signed_in(),
            probes.local_servers(),
            self._registry.catch_up(),
        )
        signed_in = {"claude": claude_in, "codex": codex_in}
        offers = {entry.id: self._offer(entry) for entry in PRESETS}
        return Catalog(
            presets=tuple(
                PresetView(
                    id=entry.id,
                    label=entry.label,
                    provider=entry.adapter,
                    base_url=entry.base_url,
                    needs_key=entry.needs_key,
                    editable_url=entry.editable_url,
                    context_window=entry.context_window,
                    models=offers[entry.id].models,
                    new_models=offers[entry.id].new,
                    efforts=entry.efforts,
                    hint=entry.hint,
                    connection=entry.connection,
                    key_env=entry.key_env,
                    extra=extras.extra_for(entry.adapter),
                    tool=tools.tool_for(entry.adapter),
                    readiness=readiness_of(
                        entry,
                        self._store,
                        self._directory,
                        self._environ,
                        signed_in,
                        frozenset(server.preset for server in local),
                    ),
                    key=self._key_facts(entry),
                    saved=self._store.saved(entry.id),
                )
                for entry in PRESETS
            ),
            current=self.current(),
            local=tuple(
                LocalView(name=s.name, preset=s.preset, base_url=s.base_url, models=s.models)
                for s in local
            ),
            tools=tuple(tools.inventory()),
        )

    def config(self, choice: Choice, key: str | None = None) -> AgentConfig:
        """The host's `configure` request for a choice, with the key this computer holds for it.
        A key it holds goes only to the address it was used with: another needs the key typed."""
        entry = _known(choice.preset)
        found = key or (key_source(entry, self._store, self._environ) or ("", None))[1]
        config = config_for(entry, choice, found)
        if not key and found and entry.editable_url:
            bound = self._store.addresses().get(entry.id)
            saved = self._store.saved(entry.id)
            if bound is None and saved is not None:
                # Kept before keys were bound: the address it was saved with.
                bound = config_for(entry, saved, found).base_url or ""
            if bound not in (None, ANY_ADDRESS, config.base_url or ""):
                raise AgentSetupError("a new address needs the API key typed again")
        return config

    def set_key(self, provider_id: str, key: str) -> None:
        self._store.set_key(_known(provider_id).id, key)

    def clear_key(self, provider_id: str) -> None:
        self._store.clear_key(_known(provider_id).id)

    def use(self, choice: Choice) -> None:
        """Make it this computer's agent. It must be complete: a key, a model, an address."""
        config = self.config(choice, None)
        entry = _known(choice.preset)
        if entry.editable_url and config.api_key is not None:
            self._store.bind_address(entry.id, config.base_url or "")
        self._store.choose(choice)

    async def test(self, choice: Choice, key: str | None = None) -> str:
        """Ask the provider one short question. Returns how it went, or raises why it failed."""
        config = self.config(choice, key)
        try:
            provider, _, _ = provider_for(HostSettings(data_dir=self._directory), config)
            return await probe(provider)
        except (ConfigError, ProviderError) as error:
            raise AgentSetupError(str(error)) from None
