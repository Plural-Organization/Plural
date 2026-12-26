import asyncio
import copy
import functools
import hashlib
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol, cast

from pydantic import BaseModel, ConfigDict, JsonValue

from plural.agent.providers.base import LlmImage, ToolSchema
from plural.agent.sandbox.base import ExecutionBackend, Workspace
from plural.agent.tools.truncation import FullOutputs
from plural.agent.tracing import Span
from plural.protocol.models import Provenance, ToolRisk


class ToolError(Exception):
    pass


class ToolArgs(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


def args_schema(model: type[BaseModel]) -> dict[str, Any]:
    """The JSON schema of a tool's arguments, without the titles pydantic adds: they repeat the
    names and cost the model tokens on every request.

    Built once per model: the tool list goes out with every model call, and pydantic takes
    milliseconds to build a schema. The copy keeps a caller's change out of the cache."""
    return copy.deepcopy(_schema_of(model))


@functools.cache
def _schema_of(model: type[BaseModel]) -> dict[str, Any]:
    return _untitled(model.model_json_schema())


def _untitled(node: Any) -> Any:
    if isinstance(node, dict):
        items = cast("dict[str, Any]", node).items()
        return {
            key: _untitled(value)
            for key, value in items
            if not (key == "title" and isinstance(value, str))
        }
    if isinstance(node, list):
        return [_untitled(value) for value in cast("list[Any]", node)]
    return node


@dataclass(frozen=True, slots=True)
class ToolResult:
    content: str
    is_error: bool = False
    diff: str | None = None
    terminate: bool = False
    # Nothing new yet from something still going on: asking again is waiting, not a circle.
    waiting: bool = False
    # It left a command running in the background, whose end wakes the agent.
    background: bool = False
    # It stopped waiting because somebody wrote: the calls after it, which may build on what it
    # had not finished, are not run.
    called_away: bool = False
    # What the model is to see even when code made the call and did not look at its result.
    aside: str = ""
    # Pictures and PDFs the model is shown beside the text; the room and its log keep the text.
    images: tuple[LlmImage, ...] = ()


class FileLocks:
    def __init__(self) -> None:
        self._locks: dict[Path, asyncio.Lock] = {}

    def __call__(self, path: Path) -> asyncio.Lock:
        return self._locks.setdefault(path, asyncio.Lock())


class FileStamps:
    def __init__(self) -> None:
        self._seen: dict[Path, str] = {}

    def record(self, path: Path, data: bytes) -> None:
        self._seen[path] = hashlib.sha256(data).hexdigest()

    def check(self, path: Path, data: bytes | None) -> None:
        seen = self._seen.get(path)
        if seen is None or data is None or hashlib.sha256(data).hexdigest() == seen:
            return
        raise ToolError(
            f"{path.name} changed since you last read it, possibly by someone in the session. "
            "Read it again before changing it"
        )


def _discard(_text: str) -> None:
    return None


async def no_problems(_path: Path, _before: str, _after: str) -> str:
    return ""


class Keep(Protocol):
    """Does each writing of a file it is given, told what the file holds and what it will, and
    for which prompt: the host keeps the first around it."""

    async def __call__(
        self,
        prompt_id: str | None,
        path: Path,
        before: bytes | None,
        after: bytes,
        write: Callable[[], Awaitable[None]],
    ) -> None: ...


async def _only_write(
    prompt_id: str | None,
    path: Path,
    before: bytes | None,
    after: bytes,
    write: Callable[[], Awaitable[None]],
) -> None:
    await write()


@dataclass(frozen=True, slots=True)
class ToolCtx:
    workspace: Workspace
    backend: ExecutionBackend
    # Runs a command confined, where the host has a way to (ADR 0052).
    box: ExecutionBackend | None = None
    # This call runs in the box: `backend` is `box`.
    boxed: bool = False
    locks: FileLocks = field(default_factory=FileLocks)
    stamps: FileStamps = field(default_factory=FileStamps)
    outputs: FullOutputs = field(default_factory=FullOutputs)
    emit: Callable[[str], None] = _discard
    keep: Keep = _only_write
    # Told of each file after it is written, from what to what: says which problems that brought.
    problems: Callable[[Path, str, str], Awaitable[str]] = no_problems
    provenance: Provenance | None = None
    # The prompt this call is part of the work on: the last one the agent was given.
    prompt_id: str | None = None
    cancel: asyncio.Event | None = None
    # Set while a message for the agent waits for this call to end; None where nobody looks at it.
    wanted: asyncio.Event | None = None
    # The span of the call being run, for a tool that does traced work of its own.
    span: Span | None = None
    # Runs another tool as a call of its own, for a tool that works through other tools.
    call: "Callable[[str, Mapping[str, JsonValue]], Awaitable[ToolResult]] | None" = None

    async def write_file(self, path: Path, before: bytes | None, after: bytes) -> None:
        """Changes a file, under its lock, from what it was found to hold."""
        work = asyncio.ensure_future(
            self.keep(
                self.prompt_id,
                path,
                before,
                after,
                lambda: self.backend.write_file(path, after),
            )
        )
        try:
            await asyncio.shield(work)
        except asyncio.CancelledError:
            # The thread that writes is not stopped with its task: the change still has to be
            # noted, and the lock held until it is made.
            await asyncio.wait({work})
            raise
        self.stamps.record(path, after)


@dataclass(frozen=True, slots=True)
class Reach:
    """The path a file tool is about to touch, and whether it changes it."""

    path: str
    write: bool


@dataclass(frozen=True, slots=True)
class PreparedCall:
    name: str
    risk: ToolRisk
    subject: str
    execute: Callable[[ToolCtx], Awaitable[ToolResult]]
    reach: Reach | None = None
    # Raises when the call cannot work, before the host is asked to approve it.
    check: Callable[[ToolCtx], Awaitable[None]] | None = None


@dataclass(frozen=True, slots=True)
class ToolSpec[A: ToolArgs]:
    name: str
    description: str
    risk: ToolRisk
    args_model: type[A]
    # Rules for the system prompt, there only while the tool is declared on every request.
    guidelines: tuple[str, ...] = ()


class Tool(Protocol):
    @property
    def name(self) -> str: ...

    def schema(self) -> ToolSchema: ...

    def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall: ...


class TypedTool[A: ToolArgs](ABC):
    spec: ToolSpec[A]

    @property
    def name(self) -> str:
        return self.spec.name

    @property
    def guidelines(self) -> tuple[str, ...]:
        return self.spec.guidelines

    def schema(self) -> ToolSchema:
        return ToolSchema(
            name=self.spec.name,
            description=self.spec.description,
            parameters=args_schema(self.spec.args_model),
        )

    def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall:
        args = self.spec.args_model.model_validate(raw)
        return PreparedCall(
            name=self.spec.name,
            risk=self.spec.risk,
            subject=self.subject(args),
            execute=lambda ctx: self.run(args, ctx),
            reach=self.reach(args),
            check=lambda ctx: self.check(args, ctx),
        )

    def reach(self, args: A) -> Reach | None:
        """The path the tool touches: a path outside the workspace has to be opened by the host."""
        return None

    async def check(self, args: A, ctx: ToolCtx) -> None:
        """Raises what `run` would for a call that cannot work, so that nobody is asked to approve
        it. It changes nothing."""
        return

    @abstractmethod
    def subject(self, args: A) -> str: ...

    @abstractmethod
    async def run(self, args: A, ctx: ToolCtx) -> ToolResult: ...
