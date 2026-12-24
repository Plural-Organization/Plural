"""Sessions of other coding agents on this computer (Claude Code, Codex, pi), to continue in Plural.

Each agent keeps its conversations as JSON lines in its own folder. This finds them, reads the
human's prompts, the agent's replies and its tool calls with their results, and writes them as a
Plural session in the same folder: the calls show as Plural's own, and the agent there picks the
conversation up where it was left. What is said there later is read the same way (`news`), so the
copy keeps up (`host/follow.py`). Nothing of the other agent's files is changed.
"""

import asyncio
import difflib
import json
import re
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import suppress
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from itertools import islice
from pathlib import Path
from typing import Final, Literal, cast

from pydantic import JsonValue

from plural.protocol.events import (
    Event,
    MessageEnded,
    MessageStarted,
    ParticipantJoined,
    PromptAccepted,
    RunEnded,
    RunStarted,
    ToolEnded,
    ToolStarted,
)
from plural.protocol.models import (
    Delivery,
    Origin,
    Participant,
    Provenance,
    Role,
    RunEndReason,
    ToolCallView,
    ToolRisk,
)
from plural.security.secrets import Redactor
from plural.storage.sessions import TITLE_CHARS, session_path, sessions_dir
from plural.storage.sqlite_store import SqliteEventStore

Source = Literal["claude-code", "codex", "pi"]

# The newest of each agent's sessions that are offered; older ones are rarely continued.
LISTED: Final = 60
# A folder's own sessions are all offered when it is opened, up to this many of each agent's.
FOLDER_LISTED: Final = 200
# Codex keeps every folder's sessions together: this many of its newest are looked through.
CODEX_SCANNED: Final = 2_000
# A long conversation comes in by its end: the model gets what it needs to go on, not all of it.
KEPT_TURNS: Final = 80
TEXT_CHARS: Final = 6_000
TOOL_CHARS: Final = 160
# What a tool call returned, kept for the model and the transcript.
OUTPUT_CHARS: Final = 2_000
# What all of a session's tool results may take, newest first; older ones come without theirs.
OUTPUT_BUDGET: Final = 100_000
# A Codex patch is kept whole up to this, so its diff shows every file it changed.
PATCH_CHARS: Final = 20_000
HOST: Final = "p_host"
# Who wrote a session's events, and what it was made from (meta keys).
IMPORTED_FROM: Final = "imported_from"
# The moment up to which the other agent's session is in the Plural one.
IMPORTED_AS_OF: Final = "imported_as_of"
# Set when its keys are masked: a session imported by an older version may still hold them.
IMPORTED_MASKED: Final = "imported_masked"


@dataclass(frozen=True, slots=True)
class Foreign:
    """One conversation of another agent."""

    id: str
    source: Source
    path: Path
    workspace: str | None
    # One line, whole: it is cut only where it is shown or kept, after its keys are masked.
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


def pi_root(home: Path) -> Path:
    return home / ".pi" / "agent" / "sessions"


def _newest(paths: Iterator[Path]) -> list[Path]:
    found: list[tuple[float, Path]] = []
    for path in paths:
        with suppress(OSError):
            if path.is_file():
                found.append((path.stat().st_mtime, path))
    return [path for _, path in sorted(found, reverse=True)]


Json = dict[str, object]


def _obj(value: object) -> Json | None:
    return cast("Json", value) if isinstance(value, dict) else None


def _items(value: object) -> list[object]:
    return cast("list[object]", value) if isinstance(value, list) else []


def _text(value: object) -> str | None:
    return value if isinstance(value, str) else None


_HALF: Final = re.compile(r"\\u[dD][89a-fA-F]")


def _parsed(text: str) -> object:
    """What a JSON text holds. Raises `ValueError` when it is not one that can be used."""
    try:
        found: object = json.loads(text)
        if _HALF.search(text):
            # Half an emoji, as JavaScript leaves when it cuts a text inside one: it cannot be
            # stored or sent.
            found = json.loads(json.dumps(found, ensure_ascii=False).encode("utf-8", "replace"))
    except RecursionError as error:
        raise ValueError("nested too deep") from error
    return found


def _lines(path: Path) -> Iterator[Json]:
    with path.open(encoding="utf-8", errors="replace") as file:
        for line in file:
            try:
                found = _obj(_parsed(line))
            except ValueError:
                continue
            if found is not None:
                yield found


def _when(path: Path) -> datetime:
    return datetime.fromtimestamp(path.stat().st_mtime, UTC)


def _one_line(text: str) -> str:
    return " ".join(text.split())


def _clip(text: str, limit: int = TITLE_CHARS) -> str:
    line = _one_line(text)
    return line if len(line) <= limit else line[: limit - 1] + "…"


# Plural runs Claude Code and Codex as its model too (agent/providers/cli): those runs are its own
# sessions' turns, already in Plural, and not something a person did in that agent.
_PLURAL_RUN = ("The available Plural tools", "You are the model behind Plural")


def _by_plural(text: str) -> bool:
    return any(mark in text[:2000] for mark in _PLURAL_RUN)


@dataclass(frozen=True, slots=True)
class _ClaudeRead:
    """What a Claude Code file said up to `offset`, the end of its last whole line."""

    offset: int = 0
    # The bytes just before `offset`: the same ones are there while the file was only added to.
    tail: bytes = b""
    workspace: str | None = None
    # The name the person gave it, before the one Claude Code came up with.
    named: str | None = None
    title: str | None = None
    first: str | None = None
    # One of Plural's own runs: it stays one, whatever is added.
    skipped: bool = False

    def after(self, raw: bytes) -> "_ClaudeRead":
        """The same with one more line taken in."""
        try:
            line = _obj(_parsed(raw.decode("utf-8", "replace")))
        except ValueError:
            return self
        if line is None:
            return self
        kind = line.get("type")
        if kind == "custom-title":
            return replace(self, named=_text(line.get("customTitle")) or self.named)
        if kind == "ai-title":
            return replace(self, title=_text(line.get("aiTitle")) or self.title)
        if kind == "summary" and self.title is None:
            return replace(self, title=_text(line.get("summary")))
        if kind == "user" and (self.workspace is None or self.first is None):
            workspace = self.workspace or _text(line.get("cwd"))
            first = self.first if self.first is not None else _claude_prompt(line)
            skipped = self.first is None and first is not None and _by_plural(first)
            return replace(self, workspace=workspace, first=first, skipped=skipped)
        return self


# How much of a file's end is compared before it is read on from there.
_TAIL_BYTES: Final = 256
# Claude Code's files by path, as far as they were read. They only grow, to hundreds of megabytes,
# and a title may come on any line: the next look reads what was added, not the whole file.
_CLAUDE_READ: Final[dict[Path, _ClaudeRead]] = {}


def _claude_head(path: Path) -> Foreign | None:
    with path.open("rb") as file:
        read = _CLAUDE_READ.get(path, _ClaudeRead())
        file.seek(read.offset - len(read.tail))
        if file.read(len(read.tail)) != read.tail:
            # Written anew, not added to.
            read = _ClaudeRead()
            file.seek(0)
        offset, tail, now = read.offset, read.tail, read
        for raw in file:
            if read.skipped:
                break
            now = read.after(raw)
            if not raw.endswith(b"\n"):
                # Still being written: it counts for this look, and is read again on the next.
                break
            offset += len(raw)
            tail = (tail + raw)[-_TAIL_BYTES:] if len(raw) < _TAIL_BYTES else raw[-_TAIL_BYTES:]
            read = now
    _CLAUDE_READ[path] = replace(read, offset=offset, tail=tail)
    if now.first is None or now.skipped:
        return None
    return Foreign(
        id=f"claude-code:{path.stem}",
        source="claude-code",
        path=path,
        workspace=now.workspace,
        title=_one_line(now.named or now.title or now.first),
        updated_at=_when(path),
    )


def _codex_own_work(meta: Json) -> bool:
    """Whether Codex started this session for itself: a sub-agent, a review, or the check of an
    action before it runs. Its prompt is Codex's, so there is nothing a person would continue."""
    source = _obj(meta.get("source")) or {}
    return (
        "subagent" in source
        or "subAgent" in source
        or _text(meta.get("thread_source")) == "subagent"
    )


def _codex_head(path: Path) -> Foreign | None:
    workspace: str | None = None
    session: str | None = None
    first: str | None = None
    for line in _lines(path):
        payload = _obj(line.get("payload"))
        if payload is None:
            continue
        if line.get("type") == "session_meta":
            if session is not None:
                # A fork's file goes on with a copy of its parent's, which starts with its own.
                continue
            # `codex exec` runs are scripts' and Plural's own, not a conversation someone had.
            if (
                payload.get("originator") == "codex_exec"
                or _codex_own_work(payload)
                or _by_plural(json.dumps(payload, ensure_ascii=False))
            ):
                return None
            workspace = _text(payload.get("cwd"))
            session = _text(payload.get("id")) or path.stem
        elif (said := _codex_said(payload)) is not None and said.role == "user":
            first = said.text
            break
    if first is None or _by_plural(first):
        return None
    return Foreign(
        id=f"codex:{session or path.stem}",
        source="codex",
        path=path,
        workspace=workspace,
        title=_one_line(first),
        updated_at=_when(path),
    )


def _pi_head(path: Path) -> Foreign | None:
    workspace: str | None = None
    session = path.stem
    first: str | None = None
    for line in _lines(path):
        if line.get("type") == "session":
            workspace = _text(line.get("cwd"))
            session = _text(line.get("id")) or session
            continue
        message = _obj(line.get("message"))
        if line.get("type") != "message" or message is None or message.get("role") != "user":
            continue
        content = message.get("content")
        blocks = [block for item in _items(content) if (block := _obj(item)) is not None]
        texts = [content] if isinstance(content, str) else [b.get("text") for b in blocks]
        first = next((text for t in texts if (text := _said(t))), None)
        if first is not None:
            break
    if first is None or _by_plural(first):
        return None
    return Foreign(
        id=f"pi:{session}",
        source="pi",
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


def _codex_names(home: Path) -> dict[str, str]:
    """What Codex calls its sessions, by id: it keeps the names apart from the sessions."""
    names: dict[str, str] = {}
    with suppress(OSError):
        for line in _lines(home / ".codex" / "session_index.jsonl"):
            if (session := _text(line.get("id"))) and (name := _text(line.get("thread_name"))):
                names[f"codex:{session}"] = _one_line(name)
    return names


def _heads(home: Path, folder: Path | None) -> Iterator[Foreign]:
    """The newest sessions worth offering, each agent's in turn. What is passed over (an agent's
    own runs, throwaway folders) takes no place among them."""
    claude, codex, pi = claude_root(home), codex_root(home), pi_root(home)
    if folder is None:
        claude_files = _newest(claude.glob("*/*.jsonl"))
        codex_files = _newest(codex.glob("*/*/*/*.jsonl"))[:CODEX_SCANNED]
        pi_files = _newest(pi.glob("*/*.jsonl"))
    else:
        # Claude Code and pi keep a folder's sessions under its path, spelled as a name.
        claude_files = _newest(claude.glob(f"{re.sub(r'[^A-Za-z0-9]', '-', str(folder))}/*.jsonl"))
        pi_files = _newest(pi.glob(f"--{str(folder).strip('/').replace('/', '-')}--/*.jsonl"))
        # Codex keeps them by date: its first line names the folder.
        codex_files = [
            path
            for path in _newest(codex.glob("*/*/*/*.jsonl"))[:CODEX_SCANNED]
            if _codex_in(path, folder)
        ]

    def offered(item: Foreign) -> bool:
        if folder is None:
            return _worth_listing(item, home)
        return item.workspace is not None and _same(item.workspace, folder)

    readers = ((claude_files, _claude_head), (codex_files, _codex_head), (pi_files, _pi_head))
    for files, head in readers:
        found = (
            item for path in files if (item := _head(head, path)) is not None and offered(item)
        )
        yield from islice(found, LISTED if folder is None else FOLDER_LISTED)


# A file's identity, size and time of its last change.
_Stamp = tuple[int, int, int]
# What each file was found to be. The app asks for the list every few seconds, and hardly any of
# the files changed in between.
_HEADS: Final[dict[Path, tuple[_Stamp, Foreign | None]]] = {}


def _head(read: Callable[[Path], Foreign | None], path: Path) -> Foreign | None:
    """What a file starts with, or None for one this user may not read: the others still count.
    A file is read again only when it changed."""
    try:
        # Taken before the reading: what is written meanwhile makes the next look read again.
        stat = path.stat()
        stamp = (stat.st_ino, stat.st_size, stat.st_mtime_ns)
        known = _HEADS.get(path)
        if known is not None and known[0] == stamp:
            return known[1]
        item = read(path)
    except OSError:
        return None
    _HEADS[path] = (stamp, item)
    return item


def _forget_deleted() -> None:
    for path in list(_HEADS):
        if not path.exists():
            _HEADS.pop(path, None)
            _CLAUDE_READ.pop(path, None)


def _codex_in(path: Path, folder: Path) -> bool:
    try:
        with path.open(encoding="utf-8", errors="replace") as file:
            payload = _obj((_obj(_parsed(file.readline())) or {}).get("payload")) or {}
    except (OSError, ValueError):
        return False
    cwd = _text(payload.get("cwd"))
    return cwd is not None and _same(cwd, folder)


def _same(workspace: str, folder: Path) -> bool:
    try:
        return Path(workspace).resolve() == folder.resolve()
    except OSError:
        return False


def find(home: Path, folder: Path | None = None) -> list[Foreign]:
    """Other agents' sessions on this computer, newest first: the newest of each agent's, or all
    of them that worked in `folder`, when it is given."""
    # A session Codex resumed is written to a new file under the same id: the newest one is it.
    _forget_deleted()
    newest: dict[str, Foreign] = {}
    for item in sorted(_heads(home, folder), key=lambda item: item.updated_at, reverse=True):
        newest.setdefault(item.id, item)
    names = _codex_names(home)
    return [replace(item, title=_clip(names.get(item.id, item.title))) for item in newest.values()]


_ID_KEY: Final = re.compile(r"[A-Za-z0-9_.-]+")


def _first_id(path: Path) -> str | None:
    """The session id a Codex or pi file names on its first line."""
    with suppress(OSError, ValueError), path.open(encoding="utf-8", errors="replace") as file:
        first = _obj(_parsed(file.readline())) or {}
        return _text((_obj(first.get("payload")) or first).get("id"))
    return None


def find_one(home: Path, foreign: str) -> Foreign | None:
    """One session of another agent by its id ("codex:…"), however old: the listing offers a
    folder's older sessions too, so picking one must not depend on it being among the newest."""
    source, _, key = foreign.partition(":")
    if _ID_KEY.fullmatch(key) is None:
        return None
    head = {"claude-code": _claude_head, "codex": _codex_head, "pi": _pi_head}.get(source)
    if head is None:
        return None
    if source == "claude-code":
        paths = list(claude_root(home).glob(f"*/{key}.jsonl"))
    else:
        root, folders = (codex_root(home), "*/*/*/") if source == "codex" else (pi_root(home), "*/")
        # Codex and pi put the id at the end of the file's name; a file named otherwise is
        # found by the id on its first line.
        paths = list(root.glob(f"{folders}*{key}.jsonl")) or [
            path for path in root.glob(f"{folders}*.jsonl") if _first_id(path) == key
        ]
    found = [
        item for path in paths if (item := _head(head, path)) is not None and item.id == foreign
    ]
    newest = max(found, key=lambda item: item.updated_at, default=None)
    if newest is None:
        return None
    return replace(newest, title=_codex_names(home).get(newest.id, newest.title))


# -- reading one --------------------------------------------------------------------------------

# What an agent's client puts in the human's turn that the human did not write.
_NOT_SAID: Final = re.compile(
    # A tag the client wrapped around what it added (<command-name>, <task-notification>, …).
    r"^\s*(</?[A-Za-z_][\w-]*[\s>/]|# AGENTS\.md|\[Image: source:|\[Request interrupted by user|"
    r"Caveat: |This session is being continued from a previous conversation)"
)
# What a client puts before the human's words in one text with them: the open file, a selection,
# the page in the browser, each in a tag of its own.
_PUT_BEFORE: Final = re.compile(r"\s*<([A-Za-z_][\w-]*)\b[^>]*>.*?</\1>\s*", re.DOTALL)
# Text the human pasted is theirs; only the tag around it is the client's.
_PASTED: Final = re.compile(r"</?pasted_content\b[^>]*>")
# Codex's app lists files and pages first, and the human's words under a heading of their own.
_REQUEST: Final = re.compile(r"^## My request(?: for Codex)?:[ \t]*\n?", re.MULTILINE)
_BEFORE_REQUEST: Final = re.compile(r"# (?:Files |Context from |In app browser|Selected )")


def _said(text: object) -> str | None:
    """What the human wrote in a text of their turn, without what the client added to it."""
    if not isinstance(text, str):
        return None
    said = _PASTED.sub("", text).strip()
    while (added := _PUT_BEFORE.match(said)) is not None:
        said = said[added.end() :]
    if (heading := _REQUEST.search(said)) is not None and (
        heading.start() == 0 or _BEFORE_REQUEST.match(said)
    ):
        said = said[heading.end() :]
    said = said.strip()
    return None if not said or _NOT_SAID.match(said) else said


@dataclass(frozen=True, slots=True)
class Call:
    """A tool call, named as Plural's own tool when there is one, so it shows as one."""

    id: str
    name: str
    args: dict[str, object]
    subject: str
    risk: ToolRisk
    # An edit's change as a unified diff, made from the whole old and new text before `args`
    # were cut down to keep.
    diff: str | None = None


@dataclass(frozen=True, slots=True)
class Result:
    call_id: str
    ok: bool
    output: str


Step = Turn | Call | Result
# The lines of an agent's file, each with its number there.
Numbered = Iterator[tuple[int, Json]]


@dataclass(frozen=True, slots=True)
class Exchange:
    """A prompt and what the agent did for it, in order."""

    prompt: str
    steps: tuple[Step, ...]

    @property
    def reply(self) -> str:
        return "\n\n".join(step.text for step in self.steps if isinstance(step, Turn))


def _safe(value: str, fallback: str) -> str:
    # Model APIs take ids and tool names of letters, digits, _ and - only.
    cleaned = re.sub(r"[^A-Za-z0-9_-]", "_", value)[:64]
    return cleaned or fallback


def _args(value: object) -> dict[str, object]:
    if isinstance(value, str):
        try:
            value = _parsed(value)
        except ValueError:
            return {"input": value}
    found = _obj(value)
    return dict(found) if found is not None else {}


def _str(args: dict[str, object], *keys: str) -> str:
    for key in keys:
        value = args.get(key)
        if isinstance(value, str):
            return value
        if isinstance(value, list):
            parts = [str(part) for part in _items(cast("object", value))]
            # ["bash", "-lc", "the command"] is the command.
            if len(parts) == 3 and parts[1] in ("-c", "-lc"):
                return parts[2]
            return " ".join(parts)
    return ""


_READS = {"read", "grep", "glob", "ls", "web_fetch", "web_search"}
_WRITES = {"edit", "write"}


def _short(value: object) -> object:
    return (
        value[:OUTPUT_CHARS] + "…"
        if isinstance(value, str) and len(value) > OUTPUT_CHARS
        else value
    )


# What a call does as a Plural tool: its name, the arguments kept, and an edit's diff.
Mapped = tuple[str, dict[str, object], str | None]

# Codex in code mode does its work through one `exec` tool, whose input is JavaScript that calls
# the real tools: `tools.exec_command({cmd: "npm test"})`, `tools.apply_patch("*** Begin Patch…")`
# or `const patch = `…`; tools.apply_patch(patch)`. The calls inside say what it did.
_INNER: Final = re.compile(r"\btools\.(\w+)\s*\(")
_JS_STRING: Final = r"""("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)"""
# A patch is found in the script's text wherever it sits: an argument, a constant, a template
# literal, or a shell's `apply_patch <<EOF`. One cut off before its end runs to the end.
_PATCH: Final = re.compile(r"\*\*\* Begin Patch(?:.*?\*\*\* End Patch|.*\Z)", re.DOTALL)
_ESCAPES: Final = {"n": "\n", "t": "\t", "r": "\r"}
# Calls inside a script that only wait on or poll another one.
_CODE_NOISE: Final = frozenset({"write_stdin", "wait", "wait_agent"})


def _unescape(text: str) -> str:
    return re.sub(r"\\(.)", lambda found: _ESCAPES.get(found[1], found[1]), text)


def _js_values(code: str, *keys: str) -> list[str]:
    """The string literals given to `keys` in JavaScript object literals, in order. A key may be
    written bare or quoted: `{cmd: "ls"}`, `{"cmd": "ls"}`."""
    pattern = re.compile(rf"""(?:\b|["'])(?:{"|".join(keys)})["']?\s*:\s*{_JS_STRING}""")
    return [_unescape(match[1][1:-1]) for match in pattern.finditer(code)]


def _code_mode(code: str) -> list[Mapped]:
    """What a Codex code-mode `exec` did, as the Plural tools for its calls inside: its edits and
    its commands both, when it did both."""
    inner = set(_INNER.findall(code))
    found: list[Mapped] = []
    if patches := _PATCH.findall(_unescape(code)):
        found.append(_patch_call("\n".join(patches)))
    # A command that only applies the patch is the edit itself.
    commands = [cmd for cmd in _js_values(code, "cmd", "command") if "*** Begin Patch" not in cmd]
    if "exec_command" in inner and commands:
        found.append(("bash", {"command": _short("\n".join(commands))}, None))
    if found:
        return found
    if inner and inner <= _CODE_NOISE:
        return [("write_stdin", {}, None)]
    if "web__run" in inner and (pages := _js_values(code, "ref_id")):
        return [("web_fetch", {"url": "; ".join(pages)}, None)]
    if inner & {"web__run", "web_search", "search_query"} and (
        queries := _js_values(code, "q", "query")
    ):
        return [("web_search", {"query": "; ".join(queries)}, None)]
    if "view_image" in inner and (paths := _js_values(code, "path")):
        return [("read", {"path": paths[0]}, None)]
    return [("run", {"code": _short(code)}, None)]


_PATCH_FILE: Final = re.compile(r"^\*\*\* (Update|Add|Delete) File: (.+)$")


def _patch_diff(patch: str) -> tuple[list[str], str]:
    """The files a Codex `apply_patch` changes, and the change as a unified diff. The patch names
    no line numbers, so each hunk says it starts at line 1; a deleted file shows no lines."""
    files: list[str] = []
    out: list[str] = []
    hunk: list[str] = []
    kind = ""

    def close_hunk() -> None:
        if hunk:
            old = sum(1 for line in hunk if line[:1] in (" ", "-"))
            new = sum(1 for line in hunk if line[:1] in (" ", "+"))
            out.append(f"@@ -{1 if old else 0},{old} +{1 if new else 0},{new} @@")
            out.extend(hunk)
            hunk.clear()

    for line in patch.splitlines():
        if found := _PATCH_FILE.match(line):
            close_hunk()
            kind, path = found[1], found[2].strip()
            files.append(path)
            out.append("--- /dev/null" if kind == "Add" else f"--- a/{path}")
            out.append("+++ /dev/null" if kind == "Delete" else f"+++ b/{path}")
        elif line.startswith("*** Move to: ") and files:
            out[-1] = f"+++ b/{line.removeprefix('*** Move to: ').strip()}"
        elif line.startswith("@@"):
            close_hunk()
        elif line.startswith("***") or not files or kind == "Delete":
            continue
        elif kind == "Add":
            hunk.append(line if line.startswith("+") else f"+{line}")
        elif line[:1] in (" ", "-", "+"):
            hunk.append(line)
        elif line == "":
            # An empty context line loses its leading space when an editor trims the patch.
            hunk.append(" ")
    close_hunk()
    return files, "\n".join(out) + "\n" if out else ""


def _patch_call(patch: str) -> Mapped:
    files, diff = _patch_diff(patch)
    return "edit", {"path": ", ".join(files), "patch": patch[:PATCH_CHARS]}, diff or None


def _edit_diff(path: str, edits: list[tuple[str, str]]) -> str | None:
    lines = [
        line
        for old, new in edits
        for line in difflib.unified_diff(
            old.splitlines(keepends=True), new.splitlines(keepends=True), f"a/{path}", f"b/{path}"
        )
    ]
    return "".join(lines) or None


def _mapped(name: str, whole: dict[str, object], args: dict[str, object]) -> list[Mapped]:
    """A call of Claude Code, Codex or pi as the Plural tools that do the same, or none when
    Plural has no such tool. `whole` holds the arguments as they came, `args` as they are kept."""
    match name:
        case "Bash" | "bash" | "shell" | "exec_command" | "local_shell":
            return [("bash", {"command": _str(args, "command", "cmd")}, None)]
        case "exec" | "js" if code := _str(whole, "input", "code"):
            return _code_mode(code)
        case "apply_patch" if patch := _str(whole, "input", "patch"):
            return [_patch_call(patch)]
        case "MultiEdit" if path := _str(args, "file_path", "path"):
            pairs = [
                (_str(edit, "old_string"), _str(edit, "new_string"))
                for item in _items(whole.get("edits"))
                if (edit := _obj(item)) is not None
            ]
            edits = [{"old": _short(old), "new": _short(new)} for old, new in pairs]
            return [("edit", {"path": path, "edits": edits}, _edit_diff(path, pairs))]
        case "NotebookEdit" if path := _str(args, "notebook_path", "path"):
            source = _str(whole, "new_source")
            kept: dict[str, object] = {"path": path, "old": "", "new": _short(source)}
            return [("edit", kept, _edit_diff(path, [("", source)]))]
        case "WebFetch" | "web_fetch" | "fetch":
            return [("web_fetch", {"url": _str(args, "url")}, None)]
        case "WebSearch" | "web_search":
            return [("web_search", {"query": _str(args, "query", "q")}, None)]
        case "Task" | "Agent" | "spawn_agent":
            # A sub-agent: Plural shows it as one, with what it was asked and its report.
            agent = _str(args, "subagent_type", "agent_type") or "sub-agent"
            task = _str(args, "description", "task_name", "prompt")
            return [("agent", {"task": task, "agent": agent}, None)]
        case "Read" | "read":
            return [("read", {"path": _str(args, "file_path", "path")}, None)]
        case "Edit" | "edit" if path := _str(args, "file_path", "path"):
            old = _str(whole, "old_string", "oldText", "old")
            new = _str(whole, "new_string", "newText", "new")
            kept = {"path": path, "old": _short(old), "new": _short(new)}
            return [("edit", kept, _edit_diff(path, [(old, new)]))]
        case "Write" | "write":
            kept = {"path": _str(args, "file_path", "path"), "content": _str(args, "content")}
            return [("write", kept, None)]
        case "Grep" | "grep":
            path = _str(args, "path") or "."
            return [("grep", {"pattern": _str(args, "pattern"), "path": path}, None)]
        case "Glob" | "glob" | "find":
            path = _str(args, "path") or "."
            return [("glob", {"pattern": _str(args, "pattern"), "path": path}, None)]
        case "LS" | "ls":
            return [("ls", {"path": _str(args, "path") or "."}, None)]
        case _:
            return []


def _calls(call_id: str, name: str, raw: object) -> list[Call]:
    """A call of Claude Code, Codex or pi, as the Plural tools that do the same where they do. A
    Codex script that both edited and ran comes in as two calls; its result goes to the last."""
    # A patch or a code-mode script is read whole before it is cut down to keep.
    whole = _args(raw)
    args = {key: _short(value) for key, value in whole.items()}
    found = _mapped(name, whole, args)
    calls: list[Call] = []
    for index, (plural, kept, diff) in enumerate(found):
        subject = next((str(v) for v in kept.values() if v), "")
        if plural in ("bash", "run"):
            # A script of several commands reads as its first one.
            subject = subject.split("\n", 1)[0]
        risk = (
            ToolRisk.READ
            if plural in _READS
            else ToolRisk.WRITE
            if plural in _WRITES
            else ToolRisk.EXEC
        )
        own_id = call_id if index == len(found) - 1 else f"{call_id}_{plural}"
        calls.append(
            Call(_safe(own_id, "call"), plural, kept, _clip(subject, TOOL_CHARS), risk, diff)
        )
    if calls:
        return calls
    keys = (
        "command",
        "cmd",
        "file_path",
        "path",
        "pattern",
        "query",
        "url",
        "description",
        "input",
    )
    subject = _str(args, *keys) or json.dumps(args, ensure_ascii=False)
    return [
        Call(
            _safe(call_id, "call"),
            _safe(name, "tool"),
            args,
            _clip(subject, TOOL_CHARS),
            ToolRisk.EXEC,
        )
    ]


def _call(call_id: str, name: str, raw: object) -> Call:
    """A call of Claude Code or pi, which always do one thing per call."""
    return _calls(call_id, name, raw)[-1]


# How Codex says a call failed: a script that threw, a command that exited non-zero (in code
# mode's JSON results or a shell's "Exit code: N"), a patch that did not apply.
_CODEX_FAILED: Final = re.compile(
    r'^Script failed|^Exit code: [1-9]|"exit_code"\s*:\s*[1-9]|"status"\s*:\s*"rejected"'
    r"|apply_patch verification failed",
    re.MULTILINE,
)


def _codex_ok(value: object) -> bool:
    if isinstance(value, str):
        with suppress(ValueError):
            found = _obj(_parsed(value))
            meta = _obj(found.get("metadata")) if found is not None else None
            if meta is not None and isinstance(meta.get("exit_code"), int):
                return meta["exit_code"] == 0
    return _CODEX_FAILED.search(_output(value)) is None


def _output(value: object) -> str:
    if isinstance(value, str):
        with suppress(ValueError):
            found = _obj(_parsed(value))
            if found is not None and isinstance(found.get("output"), str):
                return cast("str", found["output"])
        return value
    parts = [part for item in _items(value) if (part := _obj(item)) is not None]
    return "\n".join(text for part in parts if (text := _text(part.get("text"))))


def _result(call_id: str, ok: bool, output: str) -> Result:
    return Result(_safe(call_id, "call"), ok, output[:OUTPUT_CHARS])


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


def _claude_queued(line: Json) -> str | None:
    """What the person sent while the agent was working: Claude Code hands it over mid-turn and
    keeps it as an attachment, not as a turn of theirs."""
    queued = _obj(line.get("attachment")) or {}
    if queued.get("type") != "queued_command" or queued.get("commandMode") != "prompt":
        return None
    if (_obj(queued.get("origin")) or {}).get("kind", "human") != "human":
        return None
    return _claude_prompt({"message": {"content": queued.get("prompt")}})


def _claude_steps(lines: Numbered) -> Iterator[Step]:
    for number, line in lines:
        kind = line.get("type")
        if line.get("isSidechain"):
            continue
        if kind == "attachment" and (queued := _claude_queued(line)) is not None:
            yield Turn("user", queued)
        if kind == "user":
            for block in _blocks(line):
                if block.get("type") == "tool_result":
                    call_id = _text(block.get("tool_use_id")) or ""
                    yield _result(call_id, not block.get("is_error"), _output(block.get("content")))
            if (said := _claude_prompt(line)) is not None:
                yield Turn("user", said)
        elif kind == "assistant":
            for index, block in enumerate(_blocks(line)):
                if block.get("type") == "text" and (
                    text := (_text(block.get("text")) or "").strip()
                ):
                    yield Turn("assistant", text)
                elif block.get("type") == "tool_use":
                    call_id = _text(block.get("id")) or f"call_{number}_{index}"
                    yield _call(call_id, str(block.get("name")), block.get("input"))


def _codex_said(payload: Json) -> Turn | None:
    role = payload.get("role")
    if payload.get("type") == "message" and (role == "user" or role == "assistant"):
        parts = [
            part for item in _items(payload.get("content")) if (part := _obj(item)) is not None
        ]
        texts = [_said(part.get("text")) for part in parts]
        joined = "\n\n".join(text for text in texts if text)
        return Turn("user" if role == "user" else "assistant", joined) if joined else None
    return None


def _codex_steps(lines: Numbered) -> Iterator[Step]:
    last: Turn | None = None
    for number, line in lines:
        payload = _obj(line.get("payload"))
        if line.get("type") != "response_item" or payload is None:
            continue
        kind = payload.get("type")
        call_id = _text(payload.get("call_id")) or f"call_{number}"
        if kind in ("function_call", "custom_tool_call", "local_shell_call"):
            raw = payload.get("arguments", payload.get("input", payload.get("action")))
            yield from _calls(call_id, str(payload.get("name") or "shell"), raw)
        elif kind in ("function_call_output", "custom_tool_call_output"):
            output = payload.get("output")
            yield _result(call_id, _codex_ok(output), _output(output))
        elif (turn := _codex_said(payload)) is not None and turn != last:
            # Codex writes a prompt twice when it is resent after a restart.
            yield turn
            last = turn


def _pi_steps(lines: Numbered) -> Iterator[Step]:
    for number, line in lines:
        message = _obj(line.get("message"))
        if line.get("type") != "message" or message is None:
            continue
        role = message.get("role")
        content = message.get("content")
        blocks = [block for item in _items(content) if (block := _obj(item)) is not None]
        if role == "user":
            texts = [content] if isinstance(content, str) else [b.get("text") for b in blocks]
            said = "\n\n".join(text for t in texts if (text := _said(t)))
            if said:
                yield Turn("user", said)
        elif role == "assistant":
            for index, block in enumerate(blocks):
                if block.get("type") == "text" and (
                    text := (_text(block.get("text")) or "").strip()
                ):
                    yield Turn("assistant", text)
                elif block.get("type") == "toolCall":
                    call_id = _text(block.get("id")) or f"call_{number}_{index}"
                    yield _call(call_id, str(block.get("name")), block.get("arguments"))
        elif role == "toolResult":
            call_id = _text(message.get("toolCallId")) or ""
            yield _result(call_id, not message.get("isError"), _output(content))


# Calls that only wait on or poll another one: they tell neither the model nor a reader anything.
_NOISE: Final = frozenset(
    {
        "TaskStop",
        "TaskOutput",
        "BashOutput",
        "KillShell",
        "KillBash",
        "wait",
        "write_stdin",
        "sleep",
        "wait_agent",
    }
)
_SLEEP: Final = re.compile(r"\s*sleep\s+[\d.]+\s*")


def _noise(call: Call) -> bool:
    command = call.args.get("command")
    return call.name in _NOISE or (
        call.name == "bash" and isinstance(command, str) and _SLEEP.fullmatch(command) is not None
    )


def _claude_settled(line: Json) -> bool | None:
    """Whether the agent's turn is over as of this line; None when the line does not say."""
    if line.get("isSidechain") or line.get("isMeta"):
        return None
    message = _obj(line.get("message")) or {}
    match line.get("type"):
        case "assistant":
            return message.get("stop_reason") not in (None, "tool_use")
        case "user":
            texts = [message.get("content"), *(block.get("text") for block in _blocks(line))]
            return any(isinstance(t, str) and t.startswith("[Request interrupted") for t in texts)
        case _:
            return None


def _codex_settled(line: Json) -> bool | None:
    match (_obj(line.get("payload")) or {}).get("type"):
        case "task_complete" | "turn_aborted":
            return True
        case "task_started":
            return False
        case _:
            return None


def _pi_settled(line: Json) -> bool | None:
    message = _obj(line.get("message")) or {}
    if message.get("role") == "assistant":
        return message.get("stopReason") not in (None, "toolUse")
    return False if message.get("role") == "user" else None


_READERS: Final[
    dict[Source, tuple[Callable[[Numbered], Iterator[Step]], Callable[[Json], bool | None]]]
] = {
    "claude-code": (_claude_steps, _claude_settled),
    "codex": (_codex_steps, _codex_settled),
    "pi": (_pi_steps, _pi_settled),
}


def _stamp(line: Json) -> datetime | None:
    with suppress(TypeError, ValueError):
        at = datetime.fromisoformat(cast("str", line.get("timestamp")))
        return at if at.tzinfo is not None else at.replace(tzinfo=UTC)
    return None


@dataclass(frozen=True, slots=True)
class News:
    """What another agent's session holds after a moment, or all of it."""

    # The first has no prompt when the agent went on with a turn that was already taken.
    exchanges: list[Exchange]
    # When the last of it was written; None when nothing says.
    as_of: datetime | None
    # The agent finished its turn, as far as its file says.
    settled: bool


def news(item: Foreign, redactor: Redactor, since: datetime | None = None) -> News:
    """Each prompt with the agent's replies, tool calls and their results, in order. The lines of
    every agent's file say when they were written, which is how what is new is told apart: it
    holds for a file the agent rewrote or moved, too. Keys are masked before anything is cut: half
    of one would pass for text."""
    steps_of, settled_by = _READERS[item.source]
    as_of, settled = since, False

    def lines() -> Numbered:
        nonlocal as_of, settled
        for number, line in enumerate(_lines(item.path)):
            at = _stamp(line)
            if since is not None and (at is None or at <= since):
                continue
            if at is not None and (as_of is None or at > as_of):
                as_of = at
            if (ended := settled_by(line)) is not None:
                settled = ended
            try:
                masked = redactor.clean(line)
            except RecursionError:
                continue  # nested deeper than anything said or run
            yield number, cast("Json", masked)

    dropped: set[str] = set()
    exchanges: list[tuple[str, list[Step]]] = []
    for step in steps_of(lines()):
        if isinstance(step, Call) and _noise(step):
            dropped.add(step.id)
        elif isinstance(step, Result) and step.call_id in dropped:
            continue
        elif isinstance(step, Turn) and step.role == "user":
            if exchanges and not exchanges[-1][1]:
                # Two prompts in a row went to one reply.
                prompt, _ = exchanges.pop()
                exchanges.append((f"{prompt}\n\n{step.text}", []))
            else:
                exchanges.append((step.text, []))
        elif exchanges or since is not None:
            if not exchanges:
                exchanges.append(("", []))
            if isinstance(step, Turn):
                step = Turn("assistant", step.text[:TEXT_CHARS])
            exchanges[-1][1].append(step)
    found = [Exchange(prompt[:TEXT_CHARS], tuple(steps)) for prompt, steps in exchanges]
    return News(found, as_of, settled)


def conversation(item: Foreign, redactor: Redactor) -> list[Exchange]:
    return news(item, redactor).exchanges


# -- writing it as a Plural session --------------------------------------------------------------

NAMES: Final[dict[Source, str]] = {"claude-code": "Claude Code", "codex": "Codex", "pi": "pi"}


def imported(data_dir: Path) -> dict[str, str]:
    """Which foreign sessions were imported already, as their id to the Plural session's room."""
    found: dict[str, str] = {}
    folder = sessions_dir(data_dir)
    for path in folder.glob("*.db") if folder.is_dir() else ():
        try:
            db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
            try:
                # A fork carries its parent's meta, and is a session of its own.
                row = db.execute(
                    "SELECT value FROM meta WHERE key = ? "
                    "AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'forked_from')",
                    (IMPORTED_FROM,),
                ).fetchone()
            finally:
                db.close()
        except sqlite3.Error:
            continue
        if row:
            found[str(row[0])] = path.stem
    return found


def _within_budget(exchanges: list[Exchange]) -> list[Exchange]:
    """The model reads every result again when the session goes on: the newest keep theirs, older
    ones only that they ran."""
    left = OUTPUT_BUDGET
    kept: list[Exchange] = []
    for exchange in reversed(exchanges):
        steps: list[Step] = []
        for step in exchange.steps:
            if isinstance(step, Result):
                if left <= 0 and step.output:
                    step = Result(step.call_id, step.ok, "[output not kept]")
                left -= len(step.output)
            steps.append(step)
        kept.append(Exchange(exchange.prompt, tuple(steps)))
    return kept[::-1]


def _diff(call: Call) -> str | None:
    return call.diff if call.name == "edit" else None


def _step_events(exchange: Exchange, run_id: str, message_prefix: str) -> list[Event]:
    """One exchange's replies and tool calls as the events a Plural run records."""
    events: list[Event] = []
    calls: dict[str, Call] = {}
    ended: set[str] = set()
    spoke = False
    for number, step in enumerate(exchange.steps):
        message_id = f"{message_prefix}_{number}"
        match step:
            case Turn(text=text):
                events += [
                    MessageStarted(run_id=run_id, message_id=message_id),
                    MessageEnded(run_id=run_id, message_id=message_id, text=text),
                ]
                spoke = True
            case Call() if step.id not in calls:
                if not spoke:
                    # A call belongs to a reply; one that came first gets an empty one.
                    events += [
                        MessageStarted(run_id=run_id, message_id=message_id),
                        MessageEnded(run_id=run_id, message_id=message_id, text=""),
                    ]
                    spoke = True
                calls[step.id] = step
                view = ToolCallView(
                    id=step.id,
                    name=step.name,
                    risk=step.risk,
                    subject=step.subject,
                    args=cast("dict[str, JsonValue]", step.args),
                )
                events.append(ToolStarted(run_id=run_id, call=view))
            case Result(call_id=call_id) if call_id in calls and call_id not in ended:
                ended.add(call_id)
                events.append(
                    ToolEnded(
                        run_id=run_id,
                        call_id=call_id,
                        ok=step.ok,
                        output=step.output,
                        diff=_diff(calls[call_id]),
                    )
                )
            case _:
                pass
    # A call the agent was stopped in has no result: it shows as done, with nothing it returned.
    for call_id in calls.keys() - ended:
        events.append(
            ToolEnded(
                run_id=run_id, call_id=call_id, ok=True, output="", diff=_diff(calls[call_id])
            )
        )
    return events


def newest(exchanges: list[Exchange]) -> list[Exchange]:
    """The end of a conversation, which is what the model needs to go on."""
    return _within_budget(exchanges[-KEPT_TURNS:])


def exchange_events(exchange: Exchange, prompt_id: str, run_id: str, prefix: str) -> list[Event]:
    """One exchange as the events of a Plural prompt and its run. Without a prompt it is the rest
    of a run recorded before."""
    provenance = Provenance(initiator_id=HOST, initiator_role=Role.HOST, origin=Origin.DIRECT)
    asked = PromptAccepted(
        prompt_id=prompt_id,
        author_id=HOST,
        text=exchange.prompt,
        delivery=Delivery.FOLLOW_UP,
        provenance=provenance,
    )
    return [
        *([asked] if exchange.prompt else []),
        RunStarted(
            run_id=run_id, prompt_id=prompt_id if exchange.prompt else "", provenance=provenance
        ),
        *_step_events(exchange, run_id, prefix),
        RunEnded(run_id=run_id, reason=RunEndReason.STOP),
    ]


async def write_session(
    data_dir: Path,
    item: Foreign,
    room: str,
    *,
    host_name: str,
    now: datetime,
    redactor: Redactor,
) -> Path:
    """A Plural session holding `item`'s conversation, in the folder it worked in. Its events are
    masked by `redactor` as a host masks its own: whoever joins the room reads them."""
    found = await asyncio.to_thread(news, item, redactor)
    left_out = max(0, len(found.exchanges) - KEPT_TURNS)
    exchanges = newest(found.exchanges)
    name = NAMES[item.source]
    host = Participant(id=HOST, name=host_name, role=Role.HOST)
    events: list[Event] = [ParticipantJoined(participant=host)]
    for index, exchange in enumerate(exchanges):
        if index == 0:
            # The model and the reader both learn where it came from, how old the copy is, and
            # what of it is not here (the app shows this note as the history's header).
            copied = item.updated_at.isoformat(timespec="minutes")
            note = f"[Continued from {name}; a copy as of {copied}"
            note += f"; its first {left_out} exchanges were left out]" if left_out else "]"
            exchange = Exchange(f"{note}\n\n{exchange.prompt}", exchange.steps)
        events += exchange_events(exchange, f"pm_i{index}", f"run_i{index}", f"msg_i{index}")
    target = session_path(data_dir, room)
    if target.exists():
        raise ValueError(f"session {room} already exists")
    store = await SqliteEventStore.open(target)
    try:
        for seq, event in enumerate(events):
            await store.append(redactor.scrub(event), event_id=f"ev_i{seq}", ts=now, actor_id=HOST)
        for key, value in (
            ("created_at", now.isoformat()),
            ("title", _clip(redactor.redact(item.title))),
            (IMPORTED_FROM, item.id),
            (IMPORTED_AS_OF, (found.as_of or now).isoformat()),
            (IMPORTED_MASKED, "1"),
            *([("workspace", item.workspace)] if item.workspace else []),
        ):
            await store.set_meta(key, value)
    except Exception:
        await store.close()
        target.unlink(missing_ok=True)
        raise
    await store.close()
    return target


async def mask_imported(store: SqliteEventStore, redactor: Redactor) -> bool:
    """Masks the keys in a session an older version imported as it was. Once: False when there
    was nothing to do."""
    if await store.meta(IMPORTED_FROM) is None or await store.meta(IMPORTED_MASKED):
        return False
    if title := await store.meta("title"):
        if title.endswith("…"):
            # It was cut before it was masked, so it may end with the start of a key.
            title = title[: redactor.settled(title[:-1])] + "…"
        await store.set_meta("title", redactor.redact(title))
    await store.rewrite(redactor.clean)
    await store.set_meta(IMPORTED_MASKED, "1")
    return True
