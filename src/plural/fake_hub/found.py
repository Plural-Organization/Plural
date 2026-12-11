"""Reading what a connector's own search answered (ADR 0036).

A connector is any MCP server, so its search answers in a shape of its own: a JSON list, a JSON
object with the list somewhere inside, a line of JSON per result, or plain text. This takes the
results it can tell apart, each with a title, the lines that matched and a link, and otherwise
gives the whole answer as one result. Nothing here trusts the text: it is cut, never followed.
"""

import json
from dataclasses import dataclass
from typing import Any, Final, cast

from plural.protocol.hub import CONNECTOR_HIT_TITLE_MAX, CONNECTOR_HITS_MAX

SNIPPET_CHARS: Final = 600
LINK_CHARS: Final = 2048
# How deep a list of results may sit inside the answer: `{"data": {"issues": {"nodes": []}}}`.
DEPTH: Final = 4
EMPTY: Final = ("results", "items", "hits", "matches", "documents", "issues", "nodes", "data")
TITLES: Final = ("title", "name", "subject", "summary", "key", "identifier", "filename", "path")
LINKS: Final = ("url", "html_url", "web_url", "webUrl", "link", "permalink", "href", "uri")
TEXTS: Final = (
    "snippet",
    "excerpt",
    "highlight",
    "text",
    "description",
    "body",
    "content",
    "preview",
    "summary",
)


@dataclass(frozen=True, slots=True)
class Found:
    title: str
    snippet: str
    link: str | None = None


def _line(value: object, limit: int) -> str:
    return " ".join(str(value).split())[:limit]


def _first(row: dict[str, Any], names: tuple[str, ...]) -> str | None:
    for name in names:
        value = row.get(name)
        if isinstance(value, str | int | float) and not isinstance(value, bool) and str(value):
            return str(value)
    return None


def _rows(data: object, depth: int = DEPTH) -> list[Any] | None:
    """The list of results inside an answer: the answer itself, or the first list of objects
    found going down through its objects."""
    if isinstance(data, list):
        return cast(list[Any], data)
    if not isinstance(data, dict) or depth == 0:
        return None
    inside = cast(dict[str, Any], data)
    for value in inside.values():
        if isinstance(value, list) and any(
            isinstance(item, dict) for item in cast(list[Any], value)
        ):
            return cast(list[Any], value)
    for name in EMPTY:
        # A search that found nothing still names its list.
        if inside.get(name) == []:
            return []
    for value in inside.values():
        if isinstance(value, dict):
            found = _rows(cast(object, value), depth - 1)
            if found is not None:
                return found
    return None


def _parsed(text: str) -> list[Any] | None:
    try:
        data: object = json.loads(text)
    except ValueError:
        # Several results, each a block of JSON on its own line.
        rows: list[Any] = []
        for line in text.splitlines():
            if not line.strip():
                continue
            try:
                rows.append(json.loads(line))
            except ValueError:
                return None
        return rows if rows and all(isinstance(row, dict) for row in rows) else None
    inside = _rows(data)
    if inside is None and isinstance(data, dict):
        return [data]
    return inside


def _found(row: object) -> Found | None:
    if isinstance(row, str):
        return Found("", _line(row, SNIPPET_CHARS)) if row.strip() else None
    if not isinstance(row, dict):
        return None
    fields = cast(dict[str, Any], row)
    title = _first(fields, TITLES) or ""
    link = _first(fields, LINKS)
    if link is not None and (
        not link.startswith(("https://", "http://")) or len(link) > LINK_CHARS or " " in link
    ):
        link = None
    words = _first({name: value for name, value in fields.items() if value != title}, TEXTS) or ""
    if not title and not words:
        return None
    return Found(_line(title, CONNECTOR_HIT_TITLE_MAX), _line(words, SNIPPET_CHARS), link)


def read_found(text: str, limit: int = CONNECTOR_HITS_MAX) -> list[Found]:
    """A connector's answer as results, its own order kept; the whole answer as one result when
    it is not a list this can read; none when it said nothing."""
    if not text.strip():
        return []
    rows = _parsed(text)
    if rows is not None:
        found = [item for item in map(_found, rows) if item is not None]
        if found or not rows:
            return found[:limit]
    return [Found("", _line(text, SNIPPET_CHARS))]
