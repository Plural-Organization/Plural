"""How many tokens a model takes in, as its service or its CLI says itself. For those that do not,
`registry` knows."""

import contextlib
import json
import os
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path
from typing import Final, cast
from uuid import uuid4

# Asks what the vendor publishes of one model's window.
Published = Callable[[], Awaitable[int | None]]

# A service that could not be reached for a model's window is asked again after this long.
WINDOW_RETRY_S: Final = 300.0

# What OpenAI-compatible services call it in an entry of `GET /models`: OpenRouter, Kimi and
# Together; DeepSeek and Groq; Mistral; vLLM and the servers built like it.
FIELDS: Final = ("context_length", "context_window", "max_context_length", "max_model_len")


def _size(entry: Mapping[str, object]) -> int | None:
    sizes = [value for name in FIELDS if isinstance(value := entry.get(name), int) and value > 0]
    return min(sizes, default=None)


def listed(answer: object, model: str) -> int | None:
    """The window a service's list of models gives for one of them."""
    if isinstance(answer, dict):
        answer = cast("dict[str, object]", answer).get("data")
    for raw in cast("list[object]", answer) if isinstance(answer, list) else []:
        if not isinstance(raw, dict):
            continue
        entry = cast("dict[str, object]", raw)
        if entry.get("id") != model:
            continue
        # OpenRouter also says what the server it would choose takes, which can be less.
        chosen = entry.get("top_provider")
        served = _size(cast("dict[str, object]", chosen)) if isinstance(chosen, dict) else None
        return min((size for size in (_size(entry), served) if size), default=None)
    return None


class Windows:
    """What the CLIs said of their models' windows. They say it only with an answer, so it is
    kept in a file for the sessions that start after."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path
        self._known: dict[str, int] | None = None

    def _read(self) -> dict[str, int]:
        if self._path is None:
            return {}
        try:
            found: object = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if not isinstance(found, dict):
            return {}
        return {
            name: size
            for name, size in cast("dict[str, object]", found).items()
            if isinstance(size, int) and size > 0
        }

    def get(self, name: str) -> int | None:
        if self._known is None:
            self._known = self._read()
        return self._known.get(name)

    def learn(self, name: str, window: int) -> None:
        if self.get(name) == window:
            return
        # Read again: another session may have learned of another model in the meantime.
        self._known = {**(self._known or {}), **self._read(), name: window}
        if self._path is None:
            return
        fresh = self._path.with_name(f"{self._path.name}.{uuid4().hex}")
        # Only a convenience: a session that cannot keep it still knows it itself.
        with contextlib.suppress(OSError):
            fresh.write_text(json.dumps(self._known, indent=2, sort_keys=True), encoding="utf-8")
            os.replace(fresh, self._path)
