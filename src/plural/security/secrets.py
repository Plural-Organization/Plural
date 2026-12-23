import json
import os
import re
from collections.abc import Iterable, Iterator, Mapping
from fnmatch import fnmatchcase
from functools import cache
from itertools import pairwise
from pathlib import Path, PurePath, PureWindowsPath
from typing import Final, cast

from pydantic import BaseModel

from plural.security.paths import real_path

DENIED_PATH_PATTERNS: Final = (
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "id_rsa*",
    "id_ecdsa*",
    "id_ed25519*",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".git/config",
    "*/.git/config",
)
DENIED_DIRECTORIES: Final = frozenset({".ssh", ".aws", ".gnupg", ".plural"})
SECRET_ENV_NAME: Final = re.compile(r"KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL", re.IGNORECASE)
SECRET_VALUE: Final = re.compile(
    r"sk-ant-[A-Za-z0-9_\-]{16,}"
    r"|sk-[A-Za-z0-9_\-]{20,}"
    r"|gh[pousr]_[A-Za-z0-9]{30,}"
    r"|AKIA[0-9A-Z]{16}"
    r"|xox[abprs]-[A-Za-z0-9\-]{10,}"
    r"|AIza[0-9A-Za-z_\-]{35}"
)
# The end of a text that more text could turn into, or lengthen, a match of `SECRET_VALUE`.
_PREFIXES: Final = (
    "sk-",
    "AKIA",
    "AIza",
    *(f"gh{kind}_" for kind in "pousr"),
    *(f"xox{kind}-" for kind in "abprs"),
)
SECRET_TAIL: Final = re.compile(
    "(?:"
    + "|".join(_PREFIXES)
    + r")[A-Za-z0-9_\-]*\Z|(?:"
    + "|".join(sorted({p[:n] for p in _PREFIXES for n in range(1, len(p))}, key=len, reverse=True))
    + r")\Z"
)
MASK: Final = "[REDACTED]"
MIN_SECRET_LENGTH: Final = 8


# Templates that sit next to a real .env, with placeholders for the values: not secrets.
SAFE_ENV_SUFFIXES: Final = frozenset({"example", "sample", "template", "dist", "defaults"})


# What the file tools change only with the host's say: git runs what `.git` says (hooks,
# `core.fsmonitor`), and editors, git hooks, CI, agents and MCP clients run what these say. The
# list cannot be complete: a build script or a test runs too.
WRITE_DENIED_DIRECTORIES: Final = frozenset(
    {
        ".git",
        ".vscode",
        ".husky",
        ".githooks",
        ".agents",
        ".claude",
        ".codex",
        ".gemini",
        ".opencode",
        ".cursor",
        ".devcontainer",
        ".circleci",
    }
)
WRITE_DENIED_NAMES: Final = frozenset({".mcp.json", ".envrc", ".gitlab-ci.yml"})
# Credential stores under the home folder, never read or written even inside a folder the host
# opened: tokens, keys, shell histories, keychains and browser profiles.
CREDENTIAL_STORES: Final = tuple(
    store.casefold()
    for store in (
        ".ssh",
        ".aws",
        ".gnupg",
        ".kube",
        ".azure",
        ".docker/config.json",
        ".config/gh",
        ".config/gcloud",
        ".config/op",
        ".cargo/credentials",
        ".cargo/credentials.toml",
        ".terraform.d/credentials.tfrc.json",
        ".config/git/credentials",
        ".git-credentials",
        ".netrc",
        ".password-store",
        ".local/share/keyrings",
        ".bash_history",
        ".zsh_history",
        ".zhistory",
        ".python_history",
        ".node_repl_history",
        ".psql_history",
        ".mysql_history",
        ".local/share/fish/fish_history",
        "Library/Keychains",
        "Library/Cookies",
        "Library/Safari",
        "Library/Application Support/Google/Chrome",
        "Library/Application Support/Firefox",
        "Library/Application Support/BraveSoftware",
        "Library/Application Support/Microsoft Edge",
        "Library/Application Support/Arc",
        ".mozilla",
        ".config/google-chrome",
        ".config/chromium",
        ".config/BraveSoftware",
        # The sign-ins of the agents Plural drives.
        ".claude/.credentials.json",
        ".claude/.claude.json",
        ".claude.json",
        ".codex/auth.json",
        ".codex/.credentials.json",
        ".gemini/oauth_creds.json",
        ".gemini/gemini-credentials.json",
        ".gemini/mcp-oauth-tokens.json",
        ".gemini/mcp-oauth-tokens-v2.json",
        ".qwen/oauth_creds.json",
        ".qwen/mcp-oauth-tokens.json",
        ".kimi/credentials",
        ".grok/auth.json",
        ".copilot/config.json",
        ".config/github-copilot",
        ".config/cursor/auth.json",
        ".local/share/opencode/auth.json",
        ".local/share/opencode/mcp-auth.json",
        ".local/share/amp/secrets.json",
        "AppData/Local/github-copilot",
        # Windows keeps the same things under AppData.
        "_netrc",
        "AppData/Roaming/GitHub CLI",
        "AppData/Roaming/gcloud",
        "AppData/Roaming/op",
        "AppData/Roaming/npm/etc",
        "AppData/Roaming/Mozilla",
        "AppData/Local/Mozilla",
        "AppData/Local/Google/Chrome/User Data",
        "AppData/Local/Microsoft/Edge/User Data",
        "AppData/Local/BraveSoftware",
        "AppData/Local/Packages",
        "AppData/Local/1Password",
        "AppData/Local/Microsoft/Credentials",
        "AppData/Roaming/Microsoft/Credentials",
        "AppData/Local/Microsoft/Vault",
        "AppData/Roaming/Microsoft/Vault",
        "AppData/Roaming/Microsoft/Protect",
        "AppData/Roaming/Microsoft/Crypto",
        "AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine",
    )
)
# Folders of the list that can be kept somewhere else; where they are now is in these.
_MOVED: Final = (
    ("APPDATA", "appdata/roaming/"),
    ("LOCALAPPDATA", "appdata/local/"),
    ("XDG_CONFIG_HOME", ".config/"),
    ("XDG_DATA_HOME", ".local/share/"),
    ("CLAUDE_CONFIG_DIR", ".claude/"),
    ("CODEX_HOME", ".codex/"),
    ("GROK_HOME", ".grok/"),
)


def windows_parts(parts: tuple[str, ...]) -> tuple[str, ...]:
    """The parts of a path as Windows opens them. It drops dots and spaces from the end of a
    name, so `.envrc ` and `.git.` are `.envrc` and `.git` there, and a check of the name as
    written would let through a file it is meant to stop."""
    return tuple(part.rstrip(". ") or part for part in parts)


def names_a_stream(parts: tuple[str, ...]) -> bool:
    """Whether a path on Windows names a stream of a file (`.env::$DATA`), which opens the file
    under a name no rule knows. The first part may hold a colon: it is the drive."""
    return any(":" in part for part in parts[1:])


def _as_written(path: PurePath) -> tuple[str, ...]:
    parts = tuple(part.casefold() for part in path.parts)
    return windows_parts(parts) if isinstance(path, PureWindowsPath) else parts


def is_denied_path(path: PurePath) -> bool:
    # Matched without case: macOS opens `.ENV` and `.git/CONFIG` as `.env` and `.git/config`.
    parts = _as_written(path)
    if isinstance(path, PureWindowsPath) and names_a_stream(parts):
        return True
    if DENIED_DIRECTORIES.intersection(parts):
        return True
    name = parts[-1] if parts else ""
    if name.startswith(".env.") and name.rsplit(".", 1)[-1] in SAFE_ENV_SUFFIXES:
        return False
    tidy = PureWindowsPath(*parts) if isinstance(path, PureWindowsPath) else path
    posix = tidy.as_posix().casefold()
    return any(fnmatchcase(posix, p) or fnmatchcase(name, p) for p in DENIED_PATH_PATTERNS)


def is_write_protected(path: PurePath) -> bool:
    """A file that makes another program run things when it changes: the file tools change it
    only after the host approves that change, never for a guest's run."""
    parts = _as_written(path)
    return bool(
        WRITE_DENIED_DIRECTORIES.intersection(parts)
        or (parts and parts[-1] in WRITE_DENIED_NAMES)
        or (".github", "workflows") in pairwise(parts)
        # What later sessions are told: a note goes through `remember`, which asks each time.
        or (".plural", "memory.md") in pairwise(parts)
    )


def credential_folders(home: Path) -> Iterator[tuple[Path, tuple[str, ...]]]:
    """Each folder that holds credential stores, and the stores by their path in it."""
    yield home, CREDENTIAL_STORES
    for variable, usual in _MOVED:
        if moved := os.environ.get(variable):
            there = [store for store in CREDENTIAL_STORES if store.startswith(usual)]
            yield _resolved(Path(moved)), tuple(store.removeprefix(usual) for store in there)


def is_credential_store(path: Path) -> bool:
    """An absolute path that is, or is inside, a credential store of the home folder."""
    path = local_disk(path)
    for folder, stores in credential_folders(_resolved(Path.home())):
        if path.is_relative_to(folder):
            inside = "/".join(_as_written(path.relative_to(folder)))
            if any(inside == store or inside.startswith(f"{store}/") for store in stores):
                return True
    return False


def local_disk[P: PurePath](path: P, computer: str | None = None) -> P:
    """A path that names a disk of this computer through its own network name
    (`\\\\localhost\\C$\\Users\\me`) as the disk itself (`C:\\Users\\me`): the same files under
    another name, which no rule about the home folder would know."""
    if not isinstance(path, PureWindowsPath) or not path.drive.startswith("\\\\"):
        return path
    host, _, share = path.drive.lstrip("\\").partition("\\")
    here = {"localhost", "127.0.0.1", "::1", "."}
    if name := (computer or os.environ.get("COMPUTERNAME")):
        here.add(name.casefold())
    if host.casefold() not in here or len(share) != 2 or not share.endswith("$"):
        return path
    return type(path)(f"{share[0]}:\\", *path.parts[1:])


class Redactor:
    def __init__(self, values: Iterable[str] = ()) -> None:
        self._values = sorted(
            {v for v in values if len(v) >= MIN_SECRET_LENGTH}, key=len, reverse=True
        )

    def add(self, value: str) -> None:
        if len(value) >= MIN_SECRET_LENGTH and value not in self._values:
            self._values = sorted([*self._values, value], key=len, reverse=True)

    @classmethod
    def from_environment(cls, environ: Mapping[str, str], extra: Iterable[str] = ()) -> "Redactor":
        found = [value for name, value in environ.items() if SECRET_ENV_NAME.search(name)]
        return cls([*found, *extra])

    def redact(self, text: str) -> str:
        for value in self._values:
            text = text.replace(value, MASK)
        return SECRET_VALUE.sub(MASK, text)

    def scrub[M: BaseModel](self, model: M) -> M:
        # Field by field: in encoded JSON a quote or a line break hides a secret from the search.
        raw: object = model.model_dump(mode="json")
        clean = self.clean(raw)
        return model if clean == raw else model.model_validate_json(json.dumps(clean))

    def clean(self, value: object) -> object:
        """A JSON value with every text in it masked."""
        if isinstance(value, str):
            return self.redact(value)
        if isinstance(value, dict):
            items = cast("dict[str, object]", value).items()
            return {self.redact(key): self.clean(item) for key, item in items}
        if isinstance(value, list):
            return [self.clean(item) for item in cast("list[object]", value)]
        return value

    def settled(self, text: str) -> int:
        """How much of a text that is still growing can be masked and shown now. The rest may be
        the start of a secret."""
        cut = len(text)
        if tail := SECRET_TAIL.search(text):
            cut = tail.start()
        for value in self._values:
            at = text.find(value[0], max(0, len(text) - len(value) + 1))
            while at != -1 and not value.startswith(text[at:]):
                at = text.find(value[0], at + 1)
            if at != -1:
                cut = min(cut, at)
        # Never cut through a whole secret: its two halves would each pass unmasked.
        spans = [match.span() for match in SECRET_VALUE.finditer(text)]
        for value in self._values:
            at = text.find(value)
            while at != -1:
                spans.append((at, at + len(value)))
                at = text.find(value, at + 1)
        for start, end in sorted(spans, reverse=True):
            if start < cut < end:
                cut = start
        return cut


class RedactedStreams:
    """Text that arrives in pieces (a reply, a command's output), masked as if it were whole:
    the end of a stream is held back while it could still become a secret."""

    def __init__(self, redactor: Redactor) -> None:
        self._redactor = redactor
        self._held: dict[str, str] = {}

    def feed(self, key: str, piece: str) -> str:
        """What can be shown now, possibly nothing."""
        text = self._held.pop(key, "") + piece
        cut = self._redactor.settled(text)
        if cut < len(text):
            self._held[key] = text[cut:]
        return self._redactor.redact(text[:cut])

    def close(self, key: str) -> str:
        """The stream ended: what was held back, masked."""
        return self._redactor.redact(self._held.pop(key, ""))

    def clear(self) -> None:
        self._held.clear()


@cache
def _resolved(home: Path) -> Path:
    return real_path(home)
