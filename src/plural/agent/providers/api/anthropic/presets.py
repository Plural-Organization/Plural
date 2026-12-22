"""Providers reached through the Anthropic Messages API adapter."""

from typing import Final

from plural.agent.providers.preset import EFFORTS, Preset

PRESETS: Final[tuple[Preset, ...]] = (
    Preset(
        id="anthropic",
        vendor="anthropic",
        label="Anthropic",
        adapter="anthropic",
        needs_key=True,
        models=(
            "claude-opus-5-6",
            "claude-sonnet-5-6",
            "claude-haiku-5-5",
            "claude-fable-5-2",
            "claude-opus-5-5",
            "claude-sonnet-5-5",
            "claude-fable-5-1",
        ),
        hint="Claude models with an Anthropic API key",
        key_env=("ANTHROPIC_API_KEY",),
        efforts=EFFORTS,
    ),
    Preset(
        id="minimax",
        label="MiniMax",
        adapter="anthropic",
        base_url="https://api.minimax.io/anthropic",
        needs_key=True,
        models=("MiniMax-M2.7",),
        hint="Anthropic-compatible Messages API",
    ),
    Preset(
        id="minimax_cn",
        label="MiniMax China",
        adapter="anthropic",
        base_url="https://api.minimaxi.com/anthropic",
        needs_key=True,
        models=("MiniMax-M2.7",),
        hint="Anthropic-compatible Messages API",
    ),
    Preset(
        id="vercel_ai_gateway",
        label="Vercel AI Gateway",
        adapter="anthropic",
        base_url="https://ai-gateway.vercel.sh",
        needs_key=True,
        hint="Anthropic-compatible Messages API; enter a model route",
    ),
)
