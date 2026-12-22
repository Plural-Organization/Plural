"""The models vendors sell today, and how much each takes in, from the public list at models.dev.

A model that came out this morning is known without a new version of Plural. The request says
nothing about the person or the project: it is the same file for everyone. What Plural needs of it
is kept in the data directory, so every session and a start without a network have it too.
"""

import asyncio
import contextlib
import json
import os
import re
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import asdict, dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Final, cast
from uuid import uuid4

import httpx2
import structlog

URL: Final = "https://models.dev/api.json"
TIMEOUT_S: Final = 5.0
NOT_MODIFIED: Final = 304
# How old the saved list may be when it is shown, and when a model is asked for that it lacks.
STALE_S: Final = 6 * 3600.0
MISSING_S: Final = 600.0
# No sooner than this again after a try, however it went.
RETRY_S: Final = 60.0
# A model is called new for this long, and offered on its own for that long.
NEW_FOR: Final = timedelta(days=30)
OFFERED_FOR: Final = timedelta(days=180)
MAX_OFFERED: Final = 6
# A window outside these is a mistake in the list.
SMALLEST, LARGEST = 4_000, 20_000_000

# A snapshot, an alias or a price of a model that is listed under its plain name.
_VARIANT: Final = re.compile(r":|-latest$|-\d{4,}$|@")

log = structlog.get_logger(__name__)


@dataclass(frozen=True, slots=True)
class Model:
    window: int
    released: str = ""
    # It writes text, calls tools and is not on its way out: what an agent needs.
    works: bool = False


@dataclass(frozen=True, slots=True)
class Offer:
    models: tuple[str, ...]
    new: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Fetched:
    etag: str
    # None: nothing changed since the list with the tag that was sent.
    body: bytes | None


Fetch = Callable[[str], Awaitable[Fetched]]
Vendors = Mapping[str, Mapping[str, Model]]


async def fetch(etag: str) -> Fetched:
    headers = {"If-None-Match": etag} if etag else {}
    async with httpx2.AsyncClient(timeout=TIMEOUT_S, headers=headers) as client:
        answer = await client.get(URL)
    if answer.status_code == NOT_MODIFIED:
        return Fetched(etag, None)
    answer.raise_for_status()
    return Fetched(answer.headers.get("etag", ""), answer.content)


def _dict(value: object) -> dict[str, object]:
    return cast("dict[str, object]", value) if isinstance(value, dict) else {}


def _model(raw: object) -> Model | None:
    entry = _dict(raw)
    limit = _dict(entry.get("limit"))
    # Where the answer shares the window, `input` is what is left for the prompt.
    window = limit.get("input") or limit.get("context")
    if not isinstance(window, int) or not SMALLEST <= window <= LARGEST:
        return None
    released = entry.get("release_date")
    written = _dict(entry.get("modalities")).get("output")
    return Model(
        window,
        released if isinstance(released, str) else "",
        entry.get("tool_call") is True
        and written == ["text"]
        and entry.get("status") not in ("alpha", "beta", "deprecated"),
    )


def _saved(raw: object) -> Model:
    return Model(**cast("dict[str, Any]", _dict(raw)))


def parse(body: bytes, vendors: Sequence[str]) -> Vendors:
    """The vendors Plural has a preset for; the rest of the list is left out."""
    listed = _dict(json.loads(body))
    return {
        vendor: {
            name: model
            for name, raw in _dict(_dict(listed.get(vendor)).get("models")).items()
            if (model := _model(raw)) is not None
        }
        for vendor in vendors
        if vendor in listed
    }


def _day(text: str) -> date | None:
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None  # some entries give only a month


def offer(models: Mapping[str, Model], picked: Sequence[str], today: date) -> Offer:
    """What to offer of a vendor: the models Plural was made with, and those that came out since.
    The first picked one is the default and stays first; new ones follow it, latest first."""

    def age(name: str) -> timedelta | None:
        day = _day(models[name].released) if name in models else None
        return today - day if day is not None else None

    def variant(name: str) -> bool:
        return bool(_VARIANT.search(name)) or any(
            name.startswith(f"{other}-") and name[len(other) + 1].isalpha() for other in models
        )

    latest = max((models[name].released for name in picked if name in models), default="")
    # A service that resells everybody's models: only the makers picked from it.
    makers = {name.rpartition("/")[0] for name in picked if "/" in name}
    since = [
        name
        for name, model in models.items()
        if model.works
        and name not in picked
        and (not makers or name.rpartition("/")[0] in makers)
        and (old := age(name)) is not None
        and old <= OFFERED_FOR
        and model.released >= latest
        and not variant(name)
    ]
    since.sort(key=lambda name: models[name].released, reverse=True)
    names = (*picked[:1], *since[:MAX_OFFERED], *picked[1:])
    return Offer(
        names, tuple(name for name in names if (old := age(name)) is not None and old <= NEW_FOR)
    )


class Registry:
    def __init__(
        self,
        path: Path,
        vendors: Sequence[str],
        *,
        enabled: bool = True,
        fetch: Fetch = fetch,
    ) -> None:
        self._path = path
        self._wanted = tuple(vendors)
        self._enabled = enabled
        self._fetch = fetch
        self._vendors: Vendors = {}
        self._etag = ""
        self._checked = 0.0
        self._tried = 0.0
        self._read_at: int | None = None
        self._refreshing: asyncio.Task[None] | None = None

    def offer(self, vendor: str, picked: Sequence[str]) -> Offer:
        self._read()
        return offer(self._vendors.get(vendor, {}), picked, datetime.now(UTC).date())

    async def window(self, vendor: str, model: str) -> int | None:
        """What a vendor's model takes in; the list is asked for again when it lacks the model."""
        self._read()
        found = self._vendors.get(vendor, {}).get(model)
        if found is None and vendor in self._wanted and self._older_than(MISSING_S):
            await self._refresh()
            found = self._vendors.get(vendor, {}).get(model)
        return found.window if found is not None else None

    async def catch_up(self) -> None:
        """See to it that the list is recent: wait for the first one, look for a newer one in the
        background."""
        self._read()
        if not self._vendors and self._older_than(STALE_S):
            await self._refresh()
        elif self._older_than(STALE_S) and self._refreshing is None:
            self._refreshing = asyncio.create_task(self._refresh(), name="model-registry")
            self._refreshing.add_done_callback(self._refreshed)

    def _refreshed(self, _: asyncio.Task[None]) -> None:
        self._refreshing = None

    def _older_than(self, seconds: float) -> bool:
        now = time.time()
        return self._enabled and now - self._checked > seconds and now - self._tried > RETRY_S

    def _read(self) -> None:
        """Take over what this or another process saved since."""
        try:
            changed = self._path.stat().st_mtime_ns
            if changed == self._read_at:
                return
            saved = _dict(json.loads(self._path.read_text(encoding="utf-8")))
            self._vendors = {
                vendor: {name: _saved(raw) for name, raw in _dict(models).items()}
                for vendor, models in _dict(saved.get("vendors")).items()
            }
            self._etag = str(saved.get("etag") or "")
            self._checked = float(cast("float", saved.get("checked") or 0))
            self._read_at = changed
        except (OSError, ValueError, TypeError):
            return

    async def _refresh(self) -> None:
        self._tried = time.time()
        # A list saved for fewer vendors than are wanted now has to come whole.
        whole = all(vendor in self._vendors for vendor in self._wanted)
        try:
            fetched = await self._fetch(self._etag if whole else "")
            if fetched.body is not None:
                self._vendors = await asyncio.to_thread(parse, fetched.body, self._wanted)
                self._etag = fetched.etag
        except (httpx2.HTTPError, ValueError) as error:
            log.info("models.registry_unreachable", error=str(error) or type(error).__name__)
            return
        self._checked = time.time()
        await asyncio.to_thread(self._save)

    def _save(self) -> None:
        saved = {
            "checked": self._checked,
            "etag": self._etag,
            "vendors": {
                vendor: {name: asdict(model) for name, model in models.items()}
                for vendor, models in self._vendors.items()
            },
        }
        fresh = self._path.with_name(f"{self._path.name}.{uuid4().hex}")
        with contextlib.suppress(OSError):
            fresh.write_text(json.dumps(saved), encoding="utf-8")
            os.replace(fresh, self._path)
