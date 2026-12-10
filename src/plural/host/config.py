import os
from collections.abc import Mapping
from pathlib import Path
from typing import Literal, Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from plural.agent.providers.base import Effort
from plural.agent.providers.catalog import Preset, preset
from plural.agent.providers.cli import CLI_PROVIDERS
from plural.agent.providers.preset import Adapter
from plural.protocol.hub import RoomVisibility
from plural.protocol.models import AdmissionMode, ChatMode, PromptMode

# The relay a host uses when none is named. Everything else is opt-in: --local stays on
# this machine, --bind and --public-url serve directly, --relay picks another relay.
DEFAULT_RELAY_URL = "wss://relay.plrl.host"
# The gateway a chat service (Claude, ChatGPT, Grok) sends chats through. --local turns it off.
DEFAULT_MCP_URL = "https://mcp.plrl.host"
# Where a computer is linked to an account.
DEFAULT_ACCOUNTS_URL = "https://accounts.plrl.host"


class HostSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PLURAL_", extra="ignore")

    workspace: Path = Field(default_factory=Path.cwd)
    data_dir: Path = Path("~/.plural")
    room: str | None = None
    import_from: str | None = None
    # Your own link to a room whose host was offered to you: take its seat over (ADR 0019).
    takeover: str | None = None
    title: str | None = Field(default=None, min_length=1, max_length=80)
    host_name: str = "host"
    prompt_mode: PromptMode | None = None
    chat_mode: ChatMode | None = None
    admission: AdmissionMode | None = None
    bind_host: str = "127.0.0.1"
    port: int = 7777
    public_url: str | None = None
    relay_url: str | None = None
    # Where a chat service sends chats through. The CLI fills in DEFAULT_MCP_URL; None is off.
    mcp_url: str | None = None
    # The hub channel this room is shared in. None: the room is private (ADR 0023).
    channel: str | None = Field(default=None, max_length=64, pattern=r"^[a-z]+_[A-Za-z0-9]+$")
    # Who in the channel sees and may enter a room shared now. None: the hub keeps what the room
    # had, and a room new to it is open to the organization.
    audience: RoomVisibility | None = None
    # The organization a private room belongs to, remembered on this computer only.
    organization: str | None = Field(default=None, max_length=64, pattern=r"^[a-z]+_[A-Za-z0-9]+$")
    preset: str | None = None
    provider: Adapter | None = None
    model: str | None = None
    fast_provider: Adapter | None = None
    fast_model: str | None = None
    api_key: SecretStr | None = None
    base_url: str | None = None
    effort: Effort | None = None
    max_output_tokens: int | None = Field(default=None, gt=0)
    first_token_timeout_s: float = Field(default=120, gt=0)
    idle_timeout_s: float = Field(default=60, gt=0)
    rejection_limit: int = Field(default=2, gt=0)
    guest_run_tokens: int | None = Field(default=None, gt=0)
    pinned_tools: str = ""
    # None: the provider says how much its model takes; set it for a model that cannot.
    context_window: int | None = Field(default=None, gt=0)
    compact_reserve: int = Field(default=16_384, ge=0)
    compact_keep: int = Field(default=20_000, ge=0)
    # Below this a conversation is never summarized on its own: too little to be worth a summary.
    compact_at: int = Field(default=160_000, ge=100_000)
    # A quiet room is summarized before its prompt cache lapses once the conversation is this big;
    # 0 turns it off.
    idle_compact_at: int = Field(default=100_000, ge=0)
    dump_requests: bool = False
    approval_timeout_s: float = Field(default=120, gt=0)
    token_ttl_s: int = Field(default=86_400, gt=0, le=86_400)
    invite_ttl_s: int = Field(default=3600, gt=0, le=86_400)
    # A text file of any kind; one larger than max_inline_text_bytes reaches the model cut short.
    max_attachment_bytes: int = Field(default=10_000_000, gt=0)
    max_inline_text_bytes: int = Field(default=256_000, gt=0)
    # Anthropic takes an image of at most 5 MB as base64, which grows it by a third. The apps
    # shrink a larger picture to fit; a big upload comes in parts, as a WebSocket frame holds 4 MB.
    max_image_bytes: int = Field(default=3_750_000, gt=0, le=3_750_000)
    # A PDF goes to a model that reads one as it is; Anthropic takes 32 MB in one request.
    max_document_bytes: int = Field(default=20_000_000, gt=0, le=24_000_000)
    typing_ttl_s: float = Field(default=6, gt=0)
    # A WebSocket commonly comes back at once after a network change. Keep the participant's
    # seat through that flap instead of writing a leave/join pair into the session history.
    disconnect_grace_s: float = Field(default=5, gt=0)
    join_timeout_s: float = Field(default=120, gt=0)
    max_pending_joins: int = Field(default=5, gt=0)
    max_participants: int = Field(default=20, gt=1)
    browser: str = "launch"
    # The file tools become Python functions the model calls from `run_code`, in a sandbox.
    # On by default; PLURAL_CODE_MODE=0 gives the agent the plain file tools instead.
    code_mode: bool = True
    web_search: bool = True
    web_search_model: str | None = None
    web_search_context_size: Literal["low", "medium", "high"] = "medium"
    web_search_max_uses: int | None = Field(default=5, gt=0)
    web_search_allowed_domains: list[str] = Field(default_factory=list[str])
    web_search_blocked_domains: list[str] = Field(default_factory=list[str])
    web_search_city: str | None = None
    web_search_region: str | None = None
    web_search_country: str | None = None
    web_search_timezone: str | None = None

    @field_validator("idle_compact_at")
    @classmethod
    def _idle_floor(cls, value: int) -> int:
        # As in Claude Code, a smaller conversation is not worth summarizing in a pause.
        return max(value, 100_000) if value else 0

    @model_validator(mode="after")
    def _use_preset(self) -> Self:
        for name, value in preset_values(
            self.preset, model=self.model, base_url=self.base_url
        ).items():
            if getattr(self, name) is None:
                setattr(self, name, value)
        return self

    @property
    def catalog_entry(self) -> Preset | None:
        return preset(self.preset) if self.preset else None

    def resolved_provider(self, environ: Mapping[str, str] | None = None) -> Adapter:
        if self.provider is not None:
            return self.provider
        variables = os.environ if environ is None else environ
        if variables.get("ANTHROPIC_API_KEY"):
            return "anthropic"
        if variables.get("OPENAI_API_KEY") or (self.base_url and self.model):
            return "openai"
        return "fake"

    def agent_label(self, environ: Mapping[str, str] | None = None) -> str:
        entry = self.catalog_entry
        if entry is not None and entry.adapter != "fake":
            return f"{entry.label} · {self.model or 'default'}"
        provider = self.resolved_provider(environ)
        if provider == "fake":
            return "demo agent (scripted)"
        if provider == "anthropic_oauth":
            return f"Claude OAuth · {self.model or 'claude-haiku-4-5'}"
        cli = CLI_PROVIDERS.get(provider)
        if cli is not None:
            return f"{cli.label} · {self.model or next(iter(cli.models), 'default')}"
        model = self.model or ("claude-opus-5-5" if provider == "anthropic" else "")
        where = " · local" if provider == "openai" and self.base_url else ""
        return f"{provider} · {model}{where}" if model else provider

    @property
    def state_dir(self) -> Path:
        return self.data_dir.expanduser()

    def room_url(self, room: str) -> str:
        base = self.public_url or self.relay_url or f"ws://{self.bind_host}:{self.port}"
        return f"{base.rstrip('/')}/{room}"


def preset_values(
    preset_id: str | None, *, model: str | None, base_url: str | None
) -> dict[str, str]:
    """The provider, endpoint and default model a catalog preset stands for."""
    if preset_id is None:
        return {}
    entry = preset(preset_id)
    if entry is None:
        raise ValueError(f"unknown preset {preset_id!r}")
    values = {"provider": entry.adapter}
    endpoint = (base_url if entry.editable_url else None) or entry.base_url
    if endpoint:
        values["base_url"] = endpoint
    if model or entry.models:
        values["model"] = model or entry.models[0]
    return values
