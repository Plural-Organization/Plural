"""Every provider the host can run. Clients ask the host for this catalog and keep no copy.

Each adapter keeps the providers it serves next to its code: the API adapters in a presets
module, the CLIs on their classes. This one only
puts them in the order the settings screen shows them.
"""

from pathlib import Path
from typing import Final

from plural.agent.providers import cli, demo
from plural.agent.providers.api.anthropic import presets as anthropic
from plural.agent.providers.api.openai_compat import presets as openai_compat
from plural.agent.providers.preset import Preset
from plural.agent.providers.registry import Registry

PRESETS: Final[tuple[Preset, ...]] = (
    *anthropic.PRESETS,
    *cli.PRESETS,
    *openai_compat.PRESETS,
    demo.PRESET,
)

_BY_ID: Final = {preset.id: preset for preset in PRESETS}


VENDORS: Final = tuple(sorted({preset.vendor for preset in PRESETS if preset.vendor}))


def registry(directory: Path, *, enabled: bool = True) -> Registry:
    """What the vendors of these presets sell today, kept in the data directory."""
    return Registry(directory / "models.json", VENDORS, enabled=enabled)


def preset(preset_id: str) -> Preset | None:
    return _BY_ID.get(preset_id)
