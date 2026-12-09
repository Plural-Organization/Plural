"""Sessions of other coding agents on this computer (Claude Code, Codex), to continue in Plural.

Each agent keeps its conversations as JSON lines in its own folder. This finds them, reads the
human's prompts and the agent's replies (a tool call becomes one short line of the reply), and
writes them as a Plural session in the same folder: the agent there picks the conversation up
where it was left. Nothing of the other agent's files is changed.
"""

import json
import re
import sqlite3
from collections.abc import Iterator
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Final, Literal, cast

from plural.protocol.events import (
    Event,
    MessageEnded,
    MessageStarted,
    ParticipantJoined,
    PromptAccepted,
    RunEnded,
    RunStarted,
)
from plural.protocol.models import (
    Delivery,
    Origin,
    Participant,
    Provenance,
    Role,
    RunEndReason,
)
from plural.storage.sessions import TITLE_CHARS, session_path, sessions_dir
from plural.storage.sqlite_store import SqliteEventStore

Source = Literal["claude-code", "codex"]

# The newest of each agent's sessions that are offered; older ones are rarely continued.
LISTED: Final = 60
# A long conversation comes in by its end: the model gets what it needs to go on, not all of it.
KEPT_TURNS: Final = 80
TEXT_CHARS: Final = 6_000
TOOL_CHARS: Final = 160
HOST: Final = "p_host"
# Who wrote a session's events, and what it was made from (meta keys).
IMPORTED_FROM: Final = "imported_from"


@dataclass(frozen=True, slots=True)
class Foreign:
    """One conversation of another agent."""

    id: str
    source: Source
    path: Path
    workspace: str | None
    title: str
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class Turn:
    role: Literal["user", "assistant"]
    text: str


# -- finding them ---------------------------------------------------------------------------------


def claude_root(home: Path) -> Path:
    return home / ".claude" / "projects"


def codex_root(home: Path) -> Path:
    return home / ".codex" / "sessions"


def _newest(paths: Iterator[Path]) -> list[Path]:
    found = [(path.stat().st_mtime, path) for path in paths if path.is_file()]
    return [path for _, path in sorted(found, reverse=True)[:LISTED]]


Json = dict[str, object]


def _obj(value: object) -> Json | None:
    return cast("Json", value) if isinstance(value, dict) else None


def _items(value: object) -> list[object]:
    return cast("list[object]", value) if isinstance(value, list) else []


def _text(value: object) -> str | None:
    return value if isinstance(value, str) else None


def _lines(path: Path) -> Iterator[Json]:
    with path.open(encoding="utf-8", errors="replace") as file:
        for line in file:
            try:
                found = _obj(json.loads(line))
            except ValueError:
                continue
            if found is not None:
                yield found


def _when(path: Path) -> datetime:
    return datetime.fromtimestamp(path.stat().st_mtime, UTC)


def _one_line(text: str, limit: int = TITLE_CHARS) -> str:
    line = " ".join(text.split())
    return line if len(line) <= limit else line[: limit - 1] + "…"


# Plural runs Claude Code and Codex as its model too (agent/providers/cli): those runs are its own
# sessions' turns, already in Plural, and not something a person did in that agent.
_PLURAL_RUN = ("The available Plural tools", "You are the model behind Plural")


def _by_plural(text: str) -> bool:
    return any(mark in text[:2000] for mark in _PLURAL_RUN)


def _claude_head(path: Path) -> Foreign | None:
    workspace: str | None = None
    title: str | None = None
    first: str | None = None
    for line in _lines(path):
        kind = line.get("type")
        if kind == "ai-title":
            title = _text(line.get("aiTitle")) or title
        elif kind == "summary" and title is None:
            title = _text(line.get("summary"))
        elif kind == "user":
            workspace = workspace or _text(line.get("cwd"))
            if first is None:
                first = _claude_prompt(line)
    if first is None or _by_plural(first):
        return None
    return Foreign(
        id=f"claude-code:{path.stem}",
        source="claude-code",
        path=path,
        workspace=workspace,
        title=_one_line(title or first),
        updated_at=_when(path),
    )


def _codex_head(path: Path) -> Foreign | None:
    workspace: str | None = None
    session = path.stem
    first: str | None = None
    for line in _lines(path):
        payload = _obj(line.get("payload"))
        if payload is None:
            continue
        if line.get("type") == "session_meta":
            if _by_plural(json.dumps(payload, ensure_ascii=False)):
                return None
            workspace = _text(payload.get("cwd"))
            session = _text(payload.get("id")) or session
        elif (said := _codex_said(payload)) is not None and said.role == "user":
            first = said.text
            break
    if first is None or _by_plural(first):
        return None
    return Foreign(
        id=f"codex:{session}",
        source="codex",
        path=path,
        workspace=workspace,
        title=_one_line(first),
        updated_at=_when(path),
    )


# Scripts and test runs start agents in throwaway folders: nothing there to continue.
_THROWAWAY = ("/tmp/", "/private/tmp/")


def _worth_listing(item: Foreign, home: Path) -> bool:
    # A session started in the home folder itself is not about a project: no folder to put it under.
    folder = item.workspace
    return folder is not None and not (folder + "/").startswith(_THROWAWAY) and Path(folder) != home


def find(home: Path) -> list[Foreign]:
    """Other agents' sessions on this computer, newest first."""
    found: list[Foreign] = []
    claude = claude_root(home)
    if claude.is_dir():
        for path in _newest(claude.glob("*/*.jsonl")):
            if (head := _claude_head(path)) is not None:
                found.append(head)
    codex = codex_root(home)
    if codex.is_dir():
        for path in _newest(codex.glob("*/*/*/*.jsonl")):
            if (head := _codex_head(path)) is not None:
                found.append(head)
    kept = [item for item in found if _worth_listing(item, home)]
    return sorted(kept, key=lambda item: item.updated_at, reverse=True)


# -- reading one --------------------------------------------------------------------------------

# What an agent's client puts in the human's turn that the human did not write.
_NOT_SAID = re.compile(
    # A tag the client wrapped around what it added (<command-name>, <task-notification>, …).
    r"^\s*(<[A-Za-z_][\w-]*[\s>/]|# AGENTS\.md|\[Image: source:|Caveat: |"
    r"This session is being continued from a previous conversation)"
)


def _said(text: object) -> str | None:
    if not isinstance(text, str) or not text.strip() or _NOT_SAID.match(text):
        return None
    return text.strip()


def _tool_line(name: str, args: object) -> str:
    if isinstance(args, str):
        with suppress(ValueError):
            args = json.loads(args)
    found = _obj(args)
    shown: object = args
    if found is not None:
        keys = ("command", "cmd", "file_path", "path", "pattern", "query", "url")
        key = next((k for k in keys if k in found), None)
        shown = found[key] if key else json.dumps(found, ensure_ascii=False)
    if isinstance(shown, list):
        shown = " ".join(str(part) for part in _items(cast("object", shown)))
    return f"· {name}: {_one_line(str(shown), TOOL_CHARS)}"


def _blocks(line: Json) -> list[Json]:
    message = _obj(line.get("message")) or {}
    return [block for item in _items(message.get("content")) if (block := _obj(item)) is not None]


def _claude_prompt(line: Json) -> str | None:
    # A compaction's summary is the client's, not something the person said.
    if line.get("isMeta") or line.get("isSidechain") or line.get("isCompactSummary"):
        return None
    content = (_obj(line.get("message")) or {}).get("content")
    if isinstance(content, str):
        return _said(content)
    texts = [_said(block.get("text")) for block in _blocks(line) if block.get("type") == "text"]
    return "\n\n".join(text for text in texts if text) or None


def _claude_turns(path: Path) -> Iterator[Turn]:
    for line in _lines(path):
        kind = line.get("type")
        if kind == "user" and (said := _claude_prompt(line)) is not None:
            yield Turn("user", said)
        elif kind == "assistant" and not line.get("isSidechain"):
            for block in _blocks(line):
                if block.get("type") == "text" and (
                    text := (_text(block.get("text")) or "").strip()
                ):
                    yield Turn("assistant", text)
                elif block.get("type") == "tool_use":
                    yield Turn("assistant", _tool_line(str(block.get("name")), block.get("input")))


def _codex_said(payload: Json) -> Turn | None:
    kind = payload.get("type")
    role = payload.get("role")
    if kind == "message" and (role == "user" or role == "assistant"):
        parts = [
            part for item in _items(payload.get("content")) if (part := _obj(item)) is not None
        ]
        texts = [_said(part.get("text")) for part in parts]
        joined = "\n\n".join(text for text in texts if text)
        return Turn("user" if role == "user" else "assistant", joined) if joined else None
    if kind in ("function_call", "custom_tool_call"):
        args = payload.get("arguments", payload.get("input"))
        return Turn("assistant", _tool_line(str(payload.get("name")), args))
    return None


def _codex_turns(path: Path) -> Iterator[Turn]:
    last: Turn | None = None
    for line in _lines(path):
        payload = _obj(line.get("payload"))
        if line.get("type") != "response_item" or payload is None:
            continue
        turn = _codex_said(payload)
        # Codex writes a prompt twice when it is resent after a restart.
        if turn is not None and turn != last:
            yield turn
            last = turn


def conversation(item: Foreign) -> list[tuple[str, str]]:
    """The exchanges, as (prompt, reply): a reply's parts and tool lines joined in order."""
    turns = _claude_turns(item.path) if item.source == "claude-code" else _codex_turns(item.path)
    exchanges: list[tuple[str, list[str]]] = []
    for turn in turns:
        if turn.role == "user":
            if exchanges and not exchanges[-1][1]:
                # Two prompts in a row went to one reply.
                prompt, _ = exchanges.pop()
                exchanges.append((f"{prompt}\n\n{turn.text}", []))
            else:
                exchanges.append((turn.text, []))
        elif exchanges:
            exchanges[-1][1].append(turn.text)
    return [(prompt[:TEXT_CHARS], "\n\n".join(reply)[:TEXT_CHARS]) for prompt, reply in exchanges]


# -- writing it as a Plural session --------------------------------------------------------------

NAMES: Final[dict[Source, str]] = {"claude-code": "Claude Code", "codex": "Codex"}


def imported(data_dir: Path) -> dict[str, str]:
    """Which foreign sessions were imported already, as their id to the Plural session's room."""
    found: dict[str, str] = {}
    folder = sessions_dir(data_dir)
    for path in folder.glob("*.db") if folder.is_dir() else ():
        try:
            db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
            try:
                row = db.execute(
                    "SELECT value FROM meta WHERE key = ?", (IMPORTED_FROM,)
                ).fetchone()
            finally:
                db.close()
        except sqlite3.Error:
            continue
        if row:
            found[str(row[0])] = path.stem
    return found


async def write_session(
    data_dir: Path, item: Foreign, room: str, *, host_name: str, now: datetime
) -> Path:
    """A Plural session holding `item`'s conversation, in the folder it worked in."""
    exchanges = conversation(item)
    left_out = max(0, len(exchanges) - KEPT_TURNS)
    exchanges = exchanges[left_out:]
    name = NAMES[item.source]
    host = Participant(id=HOST, name=host_name, role=Role.HOST)
    provenance = Provenance(initiator_id=HOST, initiator_role=Role.HOST, origin=Origin.DIRECT)
    events: list[Event] = [ParticipantJoined(participant=host)]
    for index, (prompt, reply) in enumerate(exchanges):
        if index == 0:
            note = f"[Continued from {name}"
            note += f"; its first {left_out} exchanges were left out]" if left_out else "]"
            prompt = f"{note}\n\n{prompt}"
        prompt_id, run_id, message_id = f"pm_i{index}", f"run_i{index}", f"msg_i{index}"
        events += [
            PromptAccepted(
                prompt_id=prompt_id,
                author_id=HOST,
                text=prompt,
                delivery=Delivery.FOLLOW_UP,
                provenance=provenance,
            ),
            RunStarted(run_id=run_id, prompt_id=prompt_id, provenance=provenance),
        ]
        if reply:
            events += [
                MessageStarted(run_id=run_id, message_id=message_id),
                MessageEnded(run_id=run_id, message_id=message_id, text=reply),
            ]
        events.append(RunEnded(run_id=run_id, reason=RunEndReason.STOP))
    target = session_path(data_dir, room)
    if target.exists():
        raise ValueError(f"session {room} already exists")
    store = await SqliteEventStore.open(target)
    try:
        for seq, event in enumerate(events):
            await store.append(event, event_id=f"ev_i{seq}", ts=now, actor_id=HOST)
        for key, value in (
            ("created_at", now.isoformat()),
            ("title", item.title[:TITLE_CHARS]),
            (IMPORTED_FROM, item.id),
            *([("workspace", item.workspace)] if item.workspace else []),
        ):
            await store.set_meta(key, value)
    except Exception:
        await store.close()
        target.unlink(missing_ok=True)
        raise
    await store.close()
    return target
