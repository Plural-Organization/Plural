"""What the project's own checker says of a file the agent has just changed (ADR 0053): the
TypeScript and Pyright servers, as an editor runs them, kept in the sandbox."""

import asyncio
import json
from abc import ABC, abstractmethod
from collections import Counter
from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

import structlog

from plural.agent.sandbox.local import Box, kill_tree
from plural.agent.tools.core.bash import sandbox_env, settle_login_path

# How long an edit waits for the answer. A server that is still starting goes on without it.
WAIT_S: Final = 4.0
ANSWER_S: Final = 60.0
IDLE_S: Final = 600.0
MAX_CHARS: Final = 500_000
MAX_SHOWN: Final = 8
TEXT_CHARS: Final = 300
MAX_FAILURES: Final = 2
MESSAGE_LIMIT: Final = 32 * 1024 * 1024
TYPESCRIPT: Final = {
    ".ts": "TS",
    ".mts": "TS",
    ".cts": "TS",
    ".tsx": "TSX",
}
PYTHON: Final = frozenset({".py", ".pyi"})
PYRIGHTS: Final = tuple(
    f"{venv}/bin/{name}"
    for venv in (".venv", "venv")
    for name in ("basedpyright-langserver", "pyright-langserver")
)

log = structlog.get_logger(__name__)


@dataclass(frozen=True, slots=True)
class Problem:
    line: int
    column: int
    text: str


class Stopped(Exception):
    """The server ended, or does not answer."""


class Server(ABC):
    """A checker that runs on, asked about one file at a time."""

    label: str

    def __init__(self, argv: tuple[str, ...], root: Path, box: Box) -> None:
        self._argv = argv
        self._root = root
        self._box = box
        self._process: asyncio.subprocess.Process | None = None
        self._reader: asyncio.Task[None] | None = None
        self._waiting: dict[object, asyncio.Future[Any]] = {}
        self._asked: int = 0

    async def start(self) -> None:
        await settle_login_path()
        argv, env = self._box.wrap(self._argv, sandbox_env())
        self._process = await asyncio.create_subprocess_exec(
            *argv,
            cwd=self._root,
            env=env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            limit=MESSAGE_LIMIT,
            start_new_session=True,
        )
        self._reader = asyncio.create_task(self._read(self._process), name=f"check:{self.label}")
        await self.greet()

    async def _read(self, process: asyncio.subprocess.Process) -> None:
        assert process.stdout is not None
        try:
            while line := await process.stdout.readline():
                name, _, value = line.partition(b":")
                if name.lower() != b"content-length":
                    continue
                while (await process.stdout.readline()).strip():
                    pass
                body = await process.stdout.readexactly(int(value))
                message: dict[str, Any] = json.loads(body)
                self.receive(message)
        except (ValueError, TypeError, AttributeError, asyncio.IncompleteReadError, OSError):
            log.warning("diagnostics.unreadable", server=self.label)
        finally:
            for waiter in self._waiting.values():
                if not waiter.done():
                    waiter.set_exception(Stopped(self.label))
            self._waiting.clear()

    def expect(self, key: object) -> asyncio.Future[Any]:
        if self._reader is None or self._reader.done():
            raise Stopped(self.label)
        waiter = self._waiting[key] = asyncio.get_running_loop().create_future()
        return waiter

    def answer(self, key: object, value: Any) -> None:
        waiter = self._waiting.pop(key, None)
        if waiter is not None and not waiter.done():
            waiter.set_result(value)

    def write(self, data: bytes) -> None:
        if self._process is None or self._process.stdin is None or self._process.stdin.is_closing():
            raise Stopped(self.label)
        self._process.stdin.write(data)

    async def stop(self) -> None:
        if self._reader is not None:
            self._reader.cancel()
        if self._process is not None and self._process.returncode is None:
            # Pyright's command only starts the server, which has to end with it.
            kill_tree(self._process.pid, force=True)
            await self._process.wait()

    async def greet(self) -> None:
        """What is said before the first file."""
        return

    @abstractmethod
    def receive(self, message: dict[str, Any]) -> None: ...

    @abstractmethod
    async def check(self, path: Path, text: str) -> list[Problem]: ...


class TypeScript(Server):
    label = "TypeScript"

    def receive(self, message: dict[str, Any]) -> None:
        if message.get("type") == "response":
            self.answer(message.get("request_seq"), message)

    def _send(self, command: str, arguments: Mapping[str, object]) -> int:
        self._asked += 1
        request = {"seq": self._asked, "type": "request", "command": command}
        self.write(json.dumps({**request, "arguments": arguments}).encode() + b"\n")
        return self._asked

    async def check(self, path: Path, text: str) -> list[Problem]:
        # Opening it again takes the new text in; tsserver reads the other files itself.
        self._send(
            "open",
            {"file": str(path), "fileContent": text, "scriptKindName": TYPESCRIPT[path.suffix]},
        )
        found: list[Problem] = []
        for command in ("syntacticDiagnosticsSync", "semanticDiagnosticsSync"):
            waiter = self.expect(self._asked + 1)
            self._send(command, {"file": str(path)})
            answer = await asyncio.wait_for(waiter, ANSWER_S)
            items: list[dict[str, Any]] = answer.get("body") or []
            for item in items:
                if item.get("category") == "error" and "start" in item:
                    at = item["start"]
                    found.append(Problem(at["line"], at["offset"], str(item["text"])))
        # Closed, so that a later check of another file reads this one from the disk.
        self._send("close", {"file": str(path)})
        return found


class Pyright(Server):
    label = "Pyright"

    def __init__(self, argv: tuple[str, ...], root: Path, box: Box) -> None:
        super().__init__(argv, root, box)
        self._versions = 0

    async def greet(self) -> None:
        waiter = self.expect("hello")
        workspace = {"uri": self._root.as_uri(), "name": self._root.name}
        self._send(
            {
                "id": "hello",
                "method": "initialize",
                "params": {
                    "processId": None,
                    "rootUri": workspace["uri"],
                    "workspaceFolders": [workspace],
                    "capabilities": {
                        "workspace": {"configuration": True, "workspaceFolders": True},
                        "textDocument": {"publishDiagnostics": {"versionSupport": True}},
                    },
                },
            }
        )
        await asyncio.wait_for(waiter, ANSWER_S)
        self._send({"method": "initialized", "params": {}})

    def _send(self, message: Mapping[str, object]) -> None:
        body = json.dumps({"jsonrpc": "2.0", **message}).encode()
        self.write(b"Content-Length: %d\r\n\r\n%s" % (len(body), body))

    def _settings(self, section: str) -> object:
        if section == "python":
            # The environment the server was found in is the project's.
            python = Path(self._argv[0]).parent / "python"
            return {"pythonPath": str(python)} if python.exists() else {}
        return {"diagnosticMode": "openFilesOnly"} if section.endswith("analysis") else {}

    def receive(self, message: dict[str, Any]) -> None:
        method = message.get("method")
        params: dict[str, Any] = message.get("params") or {}
        if method is None:
            self.answer(message.get("id"), message.get("result"))
        elif method == "textDocument/publishDiagnostics":
            self.answer((params.get("uri"), params.get("version")), params.get("diagnostics"))
        elif "id" in message:
            asked: list[dict[str, Any]] | None = (
                params.get("items", []) if method == "workspace/configuration" else None
            )
            result = (
                None
                if asked is None
                else [self._settings(str(item.get("section") or "")) for item in asked]
            )
            with suppress(Stopped):
                self._send({"id": message["id"], "result": result})

    async def check(self, path: Path, text: str) -> list[Problem]:
        self._versions += 1
        uri = path.as_uri()
        waiter = self.expect((uri, self._versions))
        document = {"uri": uri, "languageId": "python", "version": self._versions, "text": text}
        self._send({"method": "textDocument/didOpen", "params": {"textDocument": document}})
        found: list[dict[str, Any]] = await asyncio.wait_for(waiter, ANSWER_S) or []
        self._send({"method": "textDocument/didClose", "params": {"textDocument": {"uri": uri}}})
        return [
            Problem(
                item["range"]["start"]["line"] + 1,
                item["range"]["start"]["character"] + 1,
                str(item["message"]),
            )
            for item in found
            if item.get("severity", 1) == 1
        ]


def find_server(path: Path, root: Path, box: Box) -> tuple[str, Server] | None:
    """The checker the project has for a file, from its folder up to the project's own."""
    folders = [folder for folder in path.parents if folder.is_relative_to(root)]
    if path.suffix in TYPESCRIPT:
        for folder in folders:
            script = folder / "node_modules" / "typescript" / "lib" / "tsserver.js"
            if script.is_file():
                argv = ("node", str(script), "--disableAutomaticTypingAcquisition")
                return str(script), TypeScript(argv, root, box)
    if path.suffix in PYTHON:
        for folder in folders:
            for name in PYRIGHTS:
                if (command := folder / name).is_file():
                    return str(command), Pyright((str(command), "--stdio"), root, box)
    return None


class Diagnostics:
    """Tells an edit which problems it brought: those that were not there before it, each once."""

    def __init__(self, root: Path, box: Box, *, wait_s: float = WAIT_S) -> None:
        self._root = root
        self._box = box
        self._wait_s = wait_s
        self._servers: dict[str, Server] = {}
        self._failures: Counter[str] = Counter()
        self._turn = asyncio.Lock()
        self._known: dict[Path, Counter[str]] = {}
        self._tasks: set[asyncio.Task[str]] = set()
        self._idle: asyncio.TimerHandle | None = None

    async def after_edit(self, path: Path, before: str, after: str) -> str:
        """The new problems in words for the agent, or nothing: none, no checker, or no answer
        in time."""
        if path.suffix not in TYPESCRIPT and path.suffix not in PYTHON:
            return ""
        if len(after) > MAX_CHARS or not path.is_relative_to(self._root):
            return ""
        given_up = asyncio.Event()
        task = asyncio.create_task(self._compare(path, before, after, given_up), name="diagnostics")
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        done, _ = await asyncio.wait({task}, timeout=self._wait_s)
        if not done:
            given_up.set()
            return ""
        return task.result()

    async def _compare(self, path: Path, before: str, after: str, given_up: asyncio.Event) -> str:
        async with self._turn:
            found = await asyncio.to_thread(find_server, path, self._root, self._box)
            if found is None or self._failures[found[0]] >= MAX_FAILURES:
                return ""
            key, server = found
            try:
                if key in self._servers:
                    server = self._servers[key]
                else:
                    self._servers[key] = server
                    await server.start()
                if path not in self._known:
                    old = await server.check(path, before) if before else []
                    self._known[path] = Counter(problem.text for problem in old)
                problems = await server.check(path, after)
            except (Stopped, TimeoutError, OSError) as error:
                log.warning("diagnostics.failed", server=server.label, error=repr(error))
                self._failures[key] += 1
                self._servers.pop(key, None)
                await server.stop()
                return ""
            self._rest_later()
            known, now = self._known[path], Counter(problem.text for problem in problems)
            # Nobody waits for this answer any more, so the next one tells what is new here.
            self._known[path] = known & now if given_up.is_set() else now
            fresh: list[Problem] = []
            for problem in problems:
                if known[problem.text] > 0:
                    known[problem.text] -= 1
                else:
                    fresh.append(problem)
            return _in_words(server.label, fresh)

    def _rest_later(self) -> None:
        if self._idle is not None:
            self._idle.cancel()
        loop = asyncio.get_running_loop()
        self._idle = loop.call_later(IDLE_S, lambda: loop.create_task(self._rest()))

    async def _rest(self) -> None:
        async with self._turn:
            servers, self._servers = list(self._servers.values()), {}
            for server in servers:
                await server.stop()

    async def close(self) -> None:
        if self._idle is not None:
            self._idle.cancel()
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        await self._rest()


def _in_words(label: str, problems: list[Problem]) -> str:
    if not problems:
        return ""
    lines = [
        f"{problem.line}:{problem.column} {' '.join(problem.text.split())[:TEXT_CHARS]}"
        for problem in problems[:MAX_SHOWN]
    ]
    if len(problems) > MAX_SHOWN:
        lines.append(f"and {len(problems) - MAX_SHOWN} more")
    told = "\n".join(lines)
    return f"\n[{label} finds new problems here. Fix those your next edits will not:\n{told}]"
