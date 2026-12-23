"""Connects the host to MCP servers and offers their tools to the agent.

Servers come from `.mcp.json` in the workspace and `~/.plural/mcp.json`, in the `mcpServers`
format Claude Code and Cursor use, so a config can be copied or imported as is. Built-in servers,
such as the browser, start first and a configured server of the same name replaces them. A server
of the workspace's file starts only once the host enabled that exact configuration: whoever wrote
the workspace may not be the host.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import os
import re
import secrets
import tempfile
from collections import Counter
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final, TextIO, cast

import anyio
import httpx2
import structlog
from pydantic import BaseModel, ConfigDict, Field, JsonValue, ValidationError

from plural.agent.providers.base import ToolSchema
from plural.agent.tools.base import PreparedCall, ToolError, ToolResult
from plural.agent.tools.core.bash import sandbox_env, settle_login_path
from plural.agent.tools.truncation import FullOutputs, truncate_head
from plural.protocol.models import McpServerView, McpStatus, SkillScope, ToolRisk
from plural.security.locks import lock as take_lock
from plural.security.private import owner_only
from plural.security.secrets import MASK, MIN_SECRET_LENGTH, SECRET_ENV_NAME

if TYPE_CHECKING:
    from mcp import Client
    from mcp.types import CallToolResult
    from mcp.types import Tool as McpTool_

log = structlog.get_logger(__name__)

PROJECT_FILE: Final = ".mcp.json"
GLOBAL_FILE: Final = (".plural", "mcp.json")
CONNECT_TIMEOUT_S: Final = 45.0
# The client's own steps to end a launched server that ignores each of them take 6.5 seconds.
END_TIMEOUT_S: Final = 7.0
CALL_TIMEOUT_S: Final = 120.0
MAX_TOOL_NAME: Final = 64
SERVER_NAME: Final = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$")
# How much of what a server wrote before it stopped is read back to say why it stopped.
STDERR_TAIL: Final = 4096
# What the SDK says for any refusal over HTTP that carries no JSON-RPC error of its own.
HTTP_REFUSED: Final = "Server returned an error response"
UNSAFE: Final = re.compile(r"[^A-Za-z0-9_-]")
# The names of options, variables, headers and query fields whose value is a secret.
_SECRET_NAME: Final = rf"(?:{SECRET_ENV_NAME.pattern}|AUTH|PASS|PWD|(?<![A-Z])PAT(?![A-Z]))"
SECRET_OPTION: Final = re.compile(rf"(?=[\w.-]*?{_SECRET_NAME})-[\w.-]++", re.IGNORECASE)
AUTH_SCHEME: Final = r"(?:Bearer|Basic|Token)\s+"
# `--api-key=x`, `API_KEY=x`, `?apiKey=x`, `"apiKey": "x"`, `Authorization: Bearer x`. The value
# ends where a shell would go on to another command: what a server runs is never masked with it.
NAMED_SECRET: Final = re.compile(
    rf"""(?<![\w.-])(?=[\w.-]*?{_SECRET_NAME})([\w.-]++["']?\s*+[:=]\s*+["']?(?:{AUTH_SCHEME})?)"""
    r"""([^\s"'`;|&<>()]+)""",
    re.IGNORECASE,
)
# The password of an address, or the token that stands in its place.
LOGIN: Final = re.compile(r"(://(?:[^\s/?#@:]*:)?)([^\s/?#]+)(?=@)")
ORIGIN: Final = re.compile(r"(\w+://)?(?:[^/?#]*@)?([^/?#]*).*", re.DOTALL)
LAUNCH_SHOWN: Final = 500
# What an interpreter is given to run, by the end of its name.
SCRIPTS: Final = frozenset(
    f".{end}"
    for end in (
        *("py", "pyz", "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "sh", "bash", "zsh"),
        *("rb", "php", "pl", "lua", "ps1", "bat", "cmd", "go", "rs", "jar", "exe", "wasm"),
    )
)
BROWSER_SERVER: Final = "playwright"
PLAYWRIGHT_MCP: Final = "@playwright/mcp@0.0.83"
BUILTINS_OFF: Final = "disabledBuiltins"
# The built-in browser stops this long after its last call: its Chrome holds ~450 MB. Logins stay
# in its profile; open tabs close, and the next call starts it again, a few seconds.
BROWSER_IDLE_S: Final = 15 * 60.0


class McpError(Exception):
    pass


@dataclass(frozen=True, slots=True)
class ToolInfo:
    """What the agent needs of an MCP tool. Plain data, so a saved list loads without the SDK."""

    name: str
    description: str | None
    input_schema: dict[str, Any]

    @classmethod
    def of(cls, tool: McpTool_) -> ToolInfo:
        return cls(tool.name, tool.description, _schema(tool.input_schema))


def _schema(raw: object) -> dict[str, Any]:
    """A tool's arguments as they are read here and by the model's service. Servers in some
    languages write an empty map or list as null, which neither takes."""

    def without_nulls(value: Any) -> Any:
        if isinstance(value, dict):
            entries = cast("dict[str, Any]", value)
            return {k: without_nulls(v) for k, v in entries.items() if v is not None}
        if isinstance(value, list):
            return [without_nulls(item) for item in cast("list[Any]", value)]
        return value

    return {"type": "object", **(without_nulls(raw) if isinstance(raw, dict) else {})}


class ServerSpec(BaseModel):
    """One `mcpServers` entry: a command to launch, or a URL to reach."""

    model_config = ConfigDict(extra="ignore")

    type: str | None = None
    command: str | None = None
    args: list[str] = Field(default_factory=list[str])
    env: dict[str, str] = Field(default_factory=dict[str, str])
    url: str | None = None
    headers: dict[str, str] = Field(default_factory=dict[str, str])
    disabled: bool = False

    @property
    def transport(self) -> str:
        return "http" if self.url else "stdio"

    @property
    def secrets(self) -> tuple[str, ...]:
        """What the room must never see: the values of env and headers, and what the command line
        or the address holds of that kind. A token goes without the `Bearer` before it."""
        given = (*self.env.values(), *self.headers.values(), *_masked(self._launch())[1])
        bare = (re.sub(f"^{AUTH_SCHEME}", "", value, flags=re.IGNORECASE) for value in given)
        return tuple(value for value in bare if len(value) >= MIN_SECRET_LENGTH)

    def _launch(self) -> list[str]:
        return [self.url] if self.url else [self.command or "", *self.args]

    def where(self) -> str:
        """What it runs or reaches, with the secrets in it masked."""
        return " ".join(_masked(self._launch())[0]).strip()

    def digest(self) -> str:
        """Names this exact configuration: a saved tool list is only good for the same one."""
        launch = self.model_dump(exclude={"disabled"}, exclude_defaults=True)
        return hashlib.sha256(json.dumps(launch, sort_keys=True).encode()).hexdigest()[:24]


# The room sees a digest of a configuration but not its secrets. With this in it, a guess at a
# short one cannot be checked against it.
_SALT: Final = secrets.token_bytes(16)


def _masked(launch: Iterable[str]) -> tuple[list[str], list[str]]:
    """A command line, or an address, without its secrets, and the secrets."""
    shown, secrets = list[str](), list[str]()

    def mask(found: re.Match[str]) -> str:
        secrets.append(found[2])
        return found[1] + MASK

    expected = False
    for part in launch:
        if expected and not part.startswith("--"):
            secrets.append(part)
            shown.append(MASK)
            expected = False
        else:
            shown.append(LOGIN.sub(mask, NAMED_SECRET.sub(mask, part)))
            expected = SECRET_OPTION.fullmatch(part) is not None
    return shown, secrets


def read_tool_cache(path: Path) -> dict[str, list[ToolInfo]]:
    raw = _raw(path)
    found: dict[str, list[ToolInfo]] = {}
    for key, entries in raw.items():
        if not isinstance(entries, list):
            continue
        try:
            found[key] = [
                ToolInfo(str(e["name"]), e.get("description"), _schema(e.get("input_schema")))
                for e in cast("list[dict[str, Any]]", entries)
            ]
        except (KeyError, TypeError, ValueError):
            continue
    return found


def write_tool_cache(path: Path, tools: Mapping[str, list[ToolInfo]]) -> None:
    data = {
        key: [
            {"name": t.name, "description": t.description, "input_schema": t.input_schema}
            for t in infos
        ]
        for key, infos in tools.items()
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    temp.write_text(json.dumps(data), encoding="utf-8")
    temp.replace(path)


class _ServersFile(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    servers: dict[str, JsonValue] = Field(default_factory=dict[str, JsonValue], alias="mcpServers")


class _ClaudeFile(_ServersFile):
    projects: dict[str, _ServersFile] = Field(default_factory=dict[str, _ServersFile])


def _load[M: BaseModel](path: Path, model: type[M]) -> M | None:
    try:
        return model.model_validate_json(path.read_bytes())
    except FileNotFoundError:
        return None
    except (OSError, ValidationError) as error:
        log.warning("mcp.config_unreadable", path=str(path), error=str(error).splitlines()[0])
        return None


def read_config(path: Path) -> dict[str, ServerSpec]:
    parsed = _load(path, _ServersFile)
    return parse_servers(parsed.servers) if parsed is not None else {}


def parse_servers(raw: Mapping[str, JsonValue]) -> dict[str, ServerSpec]:
    found: dict[str, ServerSpec] = {}
    for name, spec in raw.items():
        if not SERVER_NAME.match(name):
            continue
        try:
            parsed = ServerSpec.model_validate(spec)
        except ValidationError:
            continue
        if parsed.command or parsed.url:
            found[name] = parsed
    return found


def write_config(path: Path, changes: Mapping[str, ServerSpec | None]) -> None:
    """Sets these servers in the file, or takes out the ones that are None. Everything else in it
    stays: other servers, and the fields of these that Plural does not know."""
    data = _editable(path)
    servers = data.setdefault("mcpServers", {})
    if not isinstance(servers, dict):
        raise McpError(f"mcpServers in {path} is not a list of servers by name; nothing is changed")
    entries = cast("dict[str, object]", servers)
    for name, spec in changes.items():
        if spec is None:
            entries.pop(name, None)
            continue
        entry = entries.get(name)
        kept = cast("dict[str, object]", entry) if isinstance(entry, dict) else {}
        unknown = {key: value for key, value in kept.items() if key not in ServerSpec.model_fields}
        entries[name] = spec.model_dump(exclude_defaults=True) | unknown
    _write(path, data)


def _editable(path: Path) -> dict[str, object]:
    """What a person's file holds, to be written back with a change. One that cannot be read is
    left alone: it holds servers, and their keys, that writing it anew would lose."""
    try:
        loaded: object = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as error:
        raise McpError(
            f"{path} cannot be read, so nothing is changed in it: {error}. Plain JSON has no "
            "comments and no comma after the last item"
        ) from None
    if not isinstance(loaded, dict):
        raise McpError(f"{path} holds no JSON object, so nothing is changed in it")
    return cast("dict[str, object]", loaded)


def _write(path: Path, data: Mapping[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Before the file is opened: opening it empties it.
    text = (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode()
    with path.open("wb") as file:
        if path.name != PROJECT_FILE:
            # The person's own servers, with the keys they are called with. A project's file is
            # the team's and keeps the rights it has.
            owner_only(file.fileno())
        file.write(text)


def _raw(path: Path) -> dict[str, object]:
    try:
        loaded: object = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return dict(cast("dict[str, object]", loaded)) if isinstance(loaded, dict) else {}


def disabled_builtins(path: Path) -> frozenset[str]:
    """Built-in servers the host turned off. Only their names are kept, so they stay current."""
    names = _raw(path).get(BUILTINS_OFF)
    return frozenset(cast("list[str]", names)) if isinstance(names, list) else frozenset()


def write_disabled_builtins(path: Path, names: Iterable[str]) -> None:
    data = _editable(path)
    data[BUILTINS_OFF] = sorted(names)
    _write(path, data)


def read_approvals(path: Path) -> set[str]:
    found = _raw(path).get("approved")
    return {str(key) for key in cast("list[object]", found)} if isinstance(found, list) else set()


def write_approvals(path: Path, keys: Iterable[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    with os.fdopen(handle, "w", encoding="utf-8") as temp:
        temp.write(json.dumps({"approved": sorted(keys)}, indent=2) + "\n")
    Path(name).replace(path)


def update_approvals(path: Path, key: str, *, approved: bool) -> set[str]:
    """Adds or drops one approval in what is on disk now: other hosts write the same file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path.with_name(f"{path.name}.lock"), "wb") as lock:
        take_lock(lock)
        keys = read_approvals(path)
        if approved:
            keys.add(key)
        else:
            keys.discard(key)
        write_approvals(path, keys)
        return keys


def importable(home: Path, workspace: Path) -> dict[str, ServerSpec]:
    """Servers already configured for Claude Code or Cursor on this machine."""
    found = read_config(home / ".cursor" / "mcp.json")
    claude = _load(home / ".claude.json", _ClaudeFile)
    if claude is not None:
        found |= parse_servers(claude.servers)
        project = claude.projects.get(str(workspace))
        if project is not None:
            found |= parse_servers(project.servers)
    return found


def browser_spec(browser: str, home: Path) -> ServerSpec:
    """Pinned Playwright MCP that drives Chrome for the agent.

    `launch` opens a Chrome window of its own on first use, with a profile under `home` so
    logins survive restarts. Any other value is a CDP endpoint to attach to; `chrome` finds
    the host's running Chrome once remote debugging is on in chrome://inspect.
    """
    args = ["-y", PLAYWRIGHT_MCP, "--image-responses", "omit"]
    if browser == "launch":
        args += ["--browser", "chrome", "--user-data-dir", str(home / "profile")]
    else:
        args += ["--cdp-endpoint", browser]
    # Snapshots and console logs go here instead of into the workspace.
    args += ["--output-dir", str(home / "output")]
    return ServerSpec(command="npx", args=args)


def _runs(path: Path) -> bool:
    return path.suffix.lower() in SCRIPTS or bool(path.stat().st_mode & 0o111)


def tool_name(server: str, tool: str) -> str:
    name = f"mcp__{server}__{UNSAFE.sub('_', tool)}"
    if len(name) <= MAX_TOOL_NAME:
        return name
    return _with_digest(name, name)


def _with_digest(name: str, of: str) -> str:
    return f"{name[: MAX_TOOL_NAME - 7]}_{hashlib.sha1(of.encode()).hexdigest()[:6]}"


@dataclass(slots=True)
class _Server:
    name: str
    spec: ServerSpec
    scope: SkillScope
    status: McpStatus = McpStatus.OFF
    error: str | None = None
    tools: dict[str, ToolInfo] = field(default_factory=lambda: {})
    # Its tools came from the saved list and nothing was started: the first call starts it.
    parked: bool = False
    client: Client | None = None
    task: asyncio.Task[None] | None = None
    stop: asyncio.Event = field(default_factory=asyncio.Event)
    # Ends a connection that is still being made. Never `task.cancel()`: it breaks off the client's
    # own cleanup, and leaves the process it launched with a task that waits for it for ever.
    starting: anyio.CancelScope | None = None
    up: asyncio.Event = field(default_factory=asyncio.Event)
    wake: asyncio.Lock = field(default_factory=asyncio.Lock)
    # Calls under way, and when the last one ended, on the event loop's clock.
    calls: int = 0
    used: float = 0.0
    # Parks it again once it has been idle long enough, for a server that may.
    nap: asyncio.Task[None] | None = None

    def digest(self) -> str | None:
        """What the host is asked to enable, by name; only the workspace's servers are asked for."""
        if self.scope is not SkillScope.PROJECT:
            return None
        return hashlib.sha256(_SALT + self.spec.digest().encode()).hexdigest()[:24]

    def view(self) -> McpServerView:
        # Everybody in the room gets this, so what a server runs is said only of the workspace's
        # own, which the host has to judge before enabling them.
        launch = self.spec.where() if self.scope is SkillScope.PROJECT else ""
        return McpServerView(
            name=self.name,
            transport=self.spec.transport,
            scope=self.scope,
            status=self.status,
            tools=len(self.tools),
            error=self.error,
            launch=launch if len(launch) <= LAUNCH_SHOWN else f"{launch[: LAUNCH_SHOWN - 1]}…",
            digest=self.digest(),
        )


class McpTool:
    """An MCP tool as the agent sees it. Every call is an exec: the host is asked first."""

    def __init__(self, hub: McpHub, server: str, info: ToolInfo, name: str) -> None:
        self._hub = hub
        self._server = server
        self._info = info
        self._name = name

    @property
    def name(self) -> str:
        return self._name

    def schema(self) -> ToolSchema:
        description = (self._info.description or self._info.name).strip()
        return ToolSchema(
            name=self._name,
            description=f"[{self._server} MCP server] {description}"[:1024],
            parameters=dict(self._info.input_schema or {"type": "object", "properties": {}}),
        )

    def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall:
        args = dict(raw)
        return PreparedCall(
            name=self._name,
            risk=ToolRisk.EXEC,
            subject=f"{self._server}/{self._info.name}",
            execute=lambda ctx: self._hub.call(
                self._server, self._info.name, args, outputs=ctx.outputs
            ),
        )


class McpHub:
    def __init__(
        self,
        *,
        workspace: Path,
        home: Path,
        logs: Path,
        on_change: Callable[[], None] = lambda: None,
        builtin: Mapping[str, ServerSpec] | None = None,
        cache: Path | None = None,
        idle: Mapping[str, float] | None = None,
        approvals: Path | None = None,
    ) -> None:
        # The workspace servers the host enabled, by configuration, kept outside the workspace.
        self._approvals = approvals
        self._approved: set[str] = set()
        # Where the tool lists of servers that started once are kept, so the next host can offer
        # the tools at once and start a server only when one of them is called.
        self._cache = cache
        self._workspace = workspace
        self._builtin = dict(builtin or {})
        # Built-in servers that stop after this many idle seconds, their tools still offered.
        self._idle = dict(idle or {})
        self._home = home
        self._logs = logs
        self._on_change = on_change
        self._servers: dict[str, _Server] = {}
        # Servers a host plugin brought, by name: they live while it is loaded, never in a file.
        self._attached: set[str] = set()

    @property
    def project_file(self) -> Path:
        return self._workspace / PROJECT_FILE

    @property
    def global_file(self) -> Path:
        return self._home.joinpath(*GLOBAL_FILE)

    def secrets(self) -> tuple[str, ...]:
        return tuple(secret for server in self._servers.values() for secret in server.spec.secrets)

    def views(self) -> tuple[McpServerView, ...]:
        return tuple(server.view() for server in self._servers.values())

    def tools(self) -> Iterable[McpTool]:
        for server in self._servers.values():
            if server.status is McpStatus.READY:
                shared = Counter(tool_name(server.name, tool) for tool in server.tools)
                for info in server.tools.values():
                    name = tool_name(server.name, info.name)
                    if shared[name] > 1 and UNSAFE.search(info.name):
                        # `read file` beside `read_file`: each can be called.
                        name = _with_digest(name, info.name)
                    yield McpTool(self, server.name, info, name)

    def _key(self, spec: ServerSpec) -> str:
        """Names a workspace server's configuration, and the workspace scripts in its command:
        a changed script needs the host's approval again."""
        scripts = hashlib.sha256()
        launched = (spec.command or "", *spec.args)
        for index, part in enumerate(launched):
            for named in (part, part.partition("=")[2]):
                script = self._script(named)
                # Past the first argument, or after a "=", may also stand what the server works
                # on, like a database: it changes all the time, and is no reason to ask again.
                if script is not None and ((index < 2 and named is part) or _runs(script)):
                    scripts.update(script.read_bytes())
        return f"{self._workspace}#{spec.digest()}#{scripts.hexdigest()[:24]}"

    def _script(self, part: str) -> Path | None:
        if not part:
            return None
        root = self._workspace.resolve()
        try:
            path = (root / part).resolve()
            return path if path.is_relative_to(root) and path.is_file() else None
        except (OSError, ValueError):
            return None  # an argument that is no path at all

    def _allowed(self, server: _Server) -> bool:
        return server.scope is not SkillScope.PROJECT or self._key(server.spec) in self._approved

    async def _approve(self, server: _Server, *, approved: bool) -> None:
        if server.scope is not SkillScope.PROJECT:
            return
        key = self._key(server.spec)
        if self._approvals is not None:
            self._approved = await asyncio.to_thread(
                update_approvals, self._approvals, key, approved=approved
            )
        elif approved:
            self._approved.add(key)
        else:
            self._approved.discard(key)

    def start(self) -> None:
        if self._approvals is not None:
            self._approved = read_approvals(self._approvals)
        off = disabled_builtins(self.global_file)
        configured = {
            **{
                name: (spec.model_copy(update={"disabled": name in off}), SkillScope.GLOBAL)
                for name, spec in self._builtin.items()
            },
            **{
                name: (spec, SkillScope.GLOBAL)
                for name, spec in read_config(self.global_file).items()
            },
        }
        for name, spec in read_config(self.project_file).items():
            # The workspace never takes the name of a server the host has: enabling that one
            # would start the workspace's command.
            if name in configured:
                log.warning("mcp.project_name_taken", server=name)
                continue
            configured[name] = (spec, SkillScope.PROJECT)
        saved = read_tool_cache(self._cache) if self._cache is not None else {}
        for name, (spec, scope) in configured.items():
            server = _Server(name=name, spec=spec, scope=scope)
            self._servers[name] = server
            # A workspace server stays off until the host enables it, whatever its file says.
            if spec.disabled or not self._allowed(server):
                continue
            known = saved.get(spec.digest())
            if known is not None:
                server.tools = {info.name: info for info in known}
                server.parked, server.status = True, McpStatus.READY
            else:
                self._launch(server)

    async def close(self) -> None:
        naps = [server.nap for server in self._servers.values() if server.nap is not None]
        for nap in naps:
            nap.cancel()
        await asyncio.gather(*naps, return_exceptions=True)
        for server in self._servers.values():
            self._end(server)
        tasks = [server.task for server in self._servers.values() if server.task is not None]
        if tasks:
            await asyncio.wait(tasks, timeout=END_TIMEOUT_S)

    async def add(self, name: str, spec: ServerSpec, scope: SkillScope) -> None:
        if not SERVER_NAME.match(name):
            raise McpError("a server name is letters, digits, - and _, up to 32 characters")
        if name in self._servers:
            raise McpError(f"{name} is already connected; remove it first")
        path = self.global_file if scope is SkillScope.GLOBAL else self.project_file
        await asyncio.to_thread(write_config, path, {name: spec})
        server = _Server(name=name, spec=spec, scope=scope)
        self._servers[name] = server
        await self._approve(server, approved=True)
        self._launch(server)
        self._on_change()

    def attach(self, name: str, spec: ServerSpec) -> None:
        """Connect a server for as long as the host keeps it, without writing it to a file."""
        if not SERVER_NAME.match(name):
            raise McpError("a server name is letters, digits, - and _, up to 32 characters")
        if name in self._servers:
            raise McpError(f"{name} is already connected")
        server = _Server(name=name, spec=spec, scope=SkillScope.GLOBAL)
        self._servers[name] = server
        self._attached.add(name)
        self._launch(server)
        self._on_change()

    async def detach(self, name: str) -> None:
        """Disconnect a server `attach` connected."""
        if name not in self._attached:
            return
        self._attached.discard(name)
        server = self._servers.pop(name, None)
        if server is not None:
            await self._halt(server)
        self._on_change()

    def attached(self) -> frozenset[str]:
        return frozenset(self._attached)

    def down(self, name: str) -> bool:
        """Whether a server is missing or did not start: reloading its plugin tries it again."""
        server = self._servers.get(name)
        return server is None or server.status is McpStatus.FAILED

    async def remove(self, name: str) -> None:
        if name in self._attached:
            raise McpError(f"{name} comes from a plugin; remove or change the plugin instead")
        server = self._get(name)
        path = self.global_file if server.scope is SkillScope.GLOBAL else self.project_file
        servers = await asyncio.to_thread(read_config, path)
        if name in self._builtin and name not in servers:
            raise McpError(f"{name} is built in; turn it off instead")
        await asyncio.to_thread(write_config, path, {name: None})
        await self._halt(server)
        del self._servers[name]
        self._on_change()

    async def toggle(self, name: str, *, enabled: bool, digest: str | None = None) -> None:
        """`digest` is that of the view the person decided by, when their client sent it."""
        if name in self._attached:
            raise McpError(f"{name} comes from a plugin; remove or change the plugin instead")
        server = self._get(name)
        path = self.global_file if server.scope is SkillScope.GLOBAL else self.project_file
        servers = await asyncio.to_thread(read_config, path)
        if name in servers:
            # What is approved and started is the file as it is now, not as it was at start.
            server.spec = servers[name]
            if enabled and digest is not None and digest != server.digest():
                self._on_change()
                raise McpError(
                    f"{name} has changed since it was shown; look at what it runs now and turn it "
                    "on again"
                )
            # Rewritten only for a real change: enabling a workspace server is usually an approval.
            if servers[name].disabled == enabled:
                switched = servers[name].model_copy(update={"disabled": not enabled})
                await asyncio.to_thread(write_config, path, {name: switched})
        elif server.scope is SkillScope.PROJECT:
            raise McpError(f"{name} is no longer in {PROJECT_FILE}")
        elif name in self._builtin:
            off = await asyncio.to_thread(disabled_builtins, self.global_file) - {name}
            await asyncio.to_thread(
                write_disabled_builtins, self.global_file, off if enabled else off | {name}
            )
        server.spec = server.spec.model_copy(update={"disabled": not enabled})
        await self._approve(server, approved=enabled)
        if enabled:
            await self._halt(server)
            self._launch(server)
        else:
            await self._halt(server)
            server.status, server.error = McpStatus.OFF, None
        self._on_change()

    async def restart(self, name: str) -> None:
        server = self._get(name)
        if not self._allowed(server):
            raise McpError(f"{name} comes from the workspace; enable it first")
        await self._halt(server)
        self._launch(server)
        self._on_change()

    async def import_servers(self) -> tuple[str, ...]:
        # Reading Claude Code and Cursor settings from disk happens off the loop.
        found = await asyncio.to_thread(importable, self._home, self._workspace)
        fresh = {name: spec for name, spec in found.items() if name not in self._servers}
        if not fresh:
            return ()
        await asyncio.to_thread(write_config, self.global_file, fresh)
        for name, spec in fresh.items():
            server = _Server(name=name, spec=spec, scope=SkillScope.GLOBAL)
            self._servers[name] = server
            if not spec.disabled:
                self._launch(server)
        self._on_change()
        return tuple(fresh)

    async def call(
        self,
        server_name: str,
        tool: str,
        args: dict[str, Any],
        *,
        outputs: FullOutputs | None = None,
    ) -> ToolResult:
        server = self._servers.get(server_name)
        if server is None:
            raise ToolError(f"the {server_name} MCP server is not connected")
        # Counted before any await, so a nap never stops a server a call is about to use.
        server.calls += 1
        try:
            if server.parked:
                await self._wake(server)
            elif server.task is not None:
                # Another call of the same moment may have just started it.
                await server.up.wait()
            if server.client is None or server.status is not McpStatus.READY:
                raise ToolError(f"the {server_name} MCP server is not connected")
            try:
                result = await asyncio.wait_for(
                    server.client.call_tool(tool, args), timeout=CALL_TIMEOUT_S
                )
            except TimeoutError:
                raise ToolError(
                    f"{server_name}/{tool} did not answer in {CALL_TIMEOUT_S:g}s"
                ) from None
            except Exception as error:
                await self._park_if_closed(server, error)
                raise ToolError(f"{server_name}/{tool} failed: {error}") from None
            return _result(result, outputs)
        finally:
            server.calls -= 1
            server.used = asyncio.get_running_loop().time()

    def _naps(self, server: _Server) -> float | None:
        """How long this server may sit idle before it stops: only a built-in one, as built."""
        if server.spec != self._builtin.get(server.name):
            return None
        return self._idle.get(server.name)

    async def _nap(self, server: _Server, after: float) -> None:
        """Stop the server once no call has used it for `after` seconds, its tools still
        offered: the next call starts it again, as one from the saved list does."""
        loop = asyncio.get_running_loop()
        while True:
            # A call under way sets `used` when it ends; until then, look again later.
            await asyncio.sleep(after if server.calls else server.used + after - loop.time())
            async with server.wake:
                if self._servers.get(server.name) is not server or server.parked:
                    return
                if server.status is not McpStatus.READY or server.task is None:
                    return
                if server.calls or server.used + after > loop.time():
                    continue
                # Under the lock: a call that comes now waits in `_wake` until it has stopped.
                server.parked = True
                await self._halt(server)
            log.info("mcp.server_parked", server=server.name, idle_s=after)
            return

    async def _park_if_closed(self, server: _Server, error: Exception) -> None:
        """A server that ended by itself is started again by the next call. The last of the calls
        under way does it: over HTTP one lost answer says nothing of the others."""
        from mcp import MCPError
        from mcp.types import CONNECTION_CLOSED

        if not isinstance(error, MCPError) or error.code != CONNECTION_CLOSED:
            return
        async with server.wake:
            if server.calls == 1 and server.task is not None and not server.stop.is_set():
                server.parked = True
                await self._halt(server)
                log.warning("mcp.server_ended", server=server.name)

    async def _wake(self, server: _Server) -> None:
        """Start a server whose tools were offered from the saved list, for its first call."""
        async with server.wake:
            if not server.parked:
                return
            if not self._allowed(server):
                # Its script was changed since the host enabled it.
                server.parked, server.status, server.tools = False, McpStatus.OFF, {}
                self._on_change()
                raise ToolError(
                    f"what the {server.name} MCP server runs has changed since the host enabled "
                    "it; the host has to enable it again"
                )
            self._launch(server, keep_tools=True)
            await server.up.wait()

    async def settled(self, name: str) -> McpServerView:
        """The server once its first connection has ended, ready or failed."""
        server = self._get(name)
        await server.up.wait()
        return server.view()

    def _get(self, name: str) -> _Server:
        server = self._servers.get(name)
        if server is None:
            raise McpError(
                f"no MCP server named {name}; have: {', '.join(self._servers) or 'none'}"
            )
        return server

    def _launch(self, server: _Server, *, keep_tools: bool = False) -> None:
        server.stop = asyncio.Event()
        server.starting = starting = anyio.CancelScope()
        server.up = asyncio.Event()
        server.parked = False
        server.error = None
        if not keep_tools:
            server.status, server.tools = McpStatus.CONNECTING, {}
        server.task = asyncio.create_task(self._run(server, starting), name=f"mcp:{server.name}")

    def _end(self, server: _Server) -> None:
        server.stop.set()
        if server.starting is not None and not server.up.is_set():
            server.starting.cancel()

    async def _halt(self, server: _Server) -> None:
        self._end(server)
        if server.task is not None:
            await asyncio.wait([server.task], timeout=END_TIMEOUT_S)
            server.task = None

    def _errlog(self, server: _Server) -> TextIO | None:
        """Where a launched server's stderr goes, for this start only: a URL has none."""
        if server.spec.url:
            return None
        self._logs.mkdir(parents=True, exist_ok=True)
        return (self._logs / f"mcp-{server.name}.log").open("a", encoding="utf-8")

    def _transport(self, server: _Server, errlog: TextIO | None) -> Any:
        from mcp.client.stdio import StdioServerParameters, stdio_client
        from mcp.client.streamable_http import streamable_http_client

        spec = server.spec
        if spec.url or errlog is None:
            return streamable_http_client(
                spec.url or "",
                http_client=httpx2.AsyncClient(headers=spec.headers, timeout=CALL_TIMEOUT_S),
            )
        # The login shell's PATH, as the agent's own commands get: opened from the Dock the host
        # has launchd's short one, without the node or uv that nvm, mise or a profile set up.
        path = {"PATH": found} if (found := sandbox_env().get("PATH")) else {}
        params = StdioServerParameters(
            command=spec.command or "", args=spec.args, env=path | spec.env, cwd=self._workspace
        )
        return stdio_client(params, errlog=errlog)

    async def _run(self, server: _Server, starting: anyio.CancelScope) -> None:
        errlog: TextIO | None = None
        wrote_from = 0
        try:
            with starting:
                client_class = await asyncio.to_thread(_client_class)
                await settle_login_path()
                errlog = await asyncio.to_thread(self._errlog, server)
                wrote_from = errlog.tell() if errlog is not None else 0
                starting.deadline = anyio.current_time() + CONNECT_TIMEOUT_S
                async with client_class(self._transport(server, errlog)) as client:
                    starting.deadline = anyio.current_time() + CONNECT_TIMEOUT_S
                    tools = await list_tools(client)
                    starting.deadline = math.inf
                    await self._ready(server, client, tools)
                    await server.stop.wait()
                    server.client = None
            if starting.cancelled_caught and not server.stop.is_set():
                raise TimeoutError
        except asyncio.CancelledError:
            raise
        except BaseException as error:
            # What goes wrong once it was told to end is nobody's to mend.
            if not server.stop.is_set():
                server.status = McpStatus.FAILED
                said = await asyncio.to_thread(_last_words, errlog, wrote_from)
                server.error = _describe(error, url=server.spec.url, said=said)
                log.warning("mcp.server_failed", server=server.name, error=server.error)
                self._on_change()
        finally:
            server.up.set()
            server.client = None
            if errlog is not None:
                errlog.close()
            # A parked server keeps offering its tools; the next call starts it again.
            if server.status is McpStatus.READY and not server.parked:
                server.status = McpStatus.OFF
                server.tools = {}

    async def _ready(self, server: _Server, client: Client, tools: dict[str, ToolInfo]) -> None:
        changed = server.tools != tools
        server.client, server.tools, server.status = client, tools, McpStatus.READY
        await self._remember(server.spec, tools)
        server.up.set()
        if (after := self._naps(server)) is not None:
            server.used = asyncio.get_running_loop().time()
            if server.nap is not None:
                server.nap.cancel()
            server.nap = asyncio.create_task(self._nap(server, after), name=f"nap:{server.name}")
        if changed or not server.parked:
            self._on_change()

    async def _remember(self, spec: ServerSpec, tools: dict[str, ToolInfo]) -> None:
        """Refresh the saved list after a real start; entries of configurations in use stay."""
        if self._cache is None:
            return
        cache = self._cache
        keep = {server.spec.digest() for server in self._servers.values()}

        def save() -> None:
            current = {k: v for k, v in read_tool_cache(cache).items() if k in keep}
            current[spec.digest()] = list(tools.values())
            write_tool_cache(cache, current)

        try:
            await asyncio.to_thread(save)
        except OSError as error:
            log.warning("mcp.cache_unwritable", path=str(cache), error=str(error))


async def list_tools(client: Client) -> dict[str, ToolInfo]:
    """Every page of a server's tools, until the last or one it has named before."""
    tools: dict[str, ToolInfo] = {}
    cursor: str | None = None
    asked = set[str]()
    while True:
        listing = await client.list_tools(cursor=cursor)
        tools |= {tool.name: ToolInfo.of(tool) for tool in listing.tools}
        cursor = listing.next_cursor
        if not cursor or cursor in asked:
            return tools
        asked.add(cursor)


def _last_words(errlog: TextIO | None, start: int) -> str | None:
    """The last line a server wrote to stderr in this start, which is usually why it stopped."""
    if errlog is None:
        return None
    try:
        errlog.flush()
        with Path(errlog.name).open("rb") as written:
            size = written.seek(0, os.SEEK_END)
            written.seek(max(start, size - STDERR_TAIL))
            lines = written.read().decode("utf-8", "replace").splitlines()
    except (OSError, ValueError):
        return None
    return next((line.strip() for line in reversed(lines) if line.strip()), None)


def _describe(failure: BaseException, *, url: str | None = None, said: str | None = None) -> str:
    error: BaseException = failure
    while isinstance(error, BaseExceptionGroup):
        group = cast("BaseExceptionGroup[BaseException]", error)
        if not group.exceptions:
            break
        error = group.exceptions[0]
    if isinstance(error, TimeoutError):
        return "did not answer in time"
    if isinstance(error, FileNotFoundError):
        return f"command not found: {error.filename or error}"
    leaf = cast("BaseException", error)
    text = (str(leaf) or type(leaf).__name__).splitlines()[0]
    if said:
        # "Connection closed" alone says nothing: the server's own last line says what broke.
        text = f"{text}: {said}"
    elif url:
        # Its path and query stay out: either may hold the token.
        origin = ORIGIN.sub(r"\1\2", url, count=1)
        text = text.replace(url, origin)
        if text == HTTP_REFUSED:
            text = f"{origin} did not answer as an MCP server; check the address and the token"
    return text[:300]


def _client_class() -> type[Client]:
    from mcp import Client

    return Client


def _result(result: CallToolResult, outputs: FullOutputs | None) -> ToolResult:
    from mcp.types import ImageContent, TextContent

    parts: list[str] = []
    for block in result.content:
        if isinstance(block, TextContent):
            parts.append(block.text)
        elif isinstance(block, ImageContent):
            parts.append(f"[image {block.mime_type}]")
        else:
            parts.append(f"[{getattr(block, 'type', 'content')}]")
    if not parts and result.structured_content is not None:
        parts.append(json.dumps(result.structured_content, ensure_ascii=False, indent=2))
    text = truncate_head("\n".join(parts), full=outputs) or "(no output)"
    if result.is_error:
        raise ToolError(text)
    return ToolResult(text)
