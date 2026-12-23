from collections.abc import Iterable
from dataclasses import dataclass
from enum import StrEnum
from typing import Protocol

from plural.agent.providers.base import ToolCallRequest, ToolSchema
from plural.agent.tools.base import PreparedCall, Tool
from plural.agent.tools.core.bash import BashKillTool, BashOutputTool, BashTool, Shells
from plural.agent.tools.core.edit import EditTool
from plural.agent.tools.core.glob import GlobTool
from plural.agent.tools.core.grep import GrepTool
from plural.agent.tools.core.ls import LsTool
from plural.agent.tools.core.read import ReadTool
from plural.agent.tools.core.write import WriteTool
from plural.agent.tools.extra.multi_edit import MultiEditTool
from plural.agent.tools.extra.web import WebFetchTool


class UnknownTool(LookupError):
    pass


class Exposure(StrEnum):
    """How the model reaches a tool."""

    CORE = "core"  # declared on every request
    DEFERRED = "deferred"  # found with tool_search, or called by its exact name, then declared


class ToolSource(Protocol):
    def tools(self) -> Iterable[Tool]: ...


@dataclass(frozen=True, slots=True)
class Entry:
    tool: Tool
    exposure: Exposure

    @property
    def group(self) -> str:
        return group_of(self.tool.name)


def group_of(name: str) -> str:
    """The family a tool belongs to: its MCP server, or the word its name starts with."""
    if name.startswith("mcp__"):
        return name.split("__")[1]
    return name.split("_")[0]


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: dict[str, Entry] = {}
        self._sources: list[tuple[ToolSource, Exposure]] = []
        self._allowed: frozenset[str] | None = None
        self._loaded: set[str] = set()
        self._pinned: frozenset[str] = frozenset()
        self._hidden: frozenset[str] = frozenset()
        self._folded: frozenset[str] = frozenset()
        self._revision = 0

    def subset(self, names: Iterable[str]) -> "ToolRegistry":
        """A view with only these tools, all declared, that follows tools registered later."""
        view = ToolRegistry()
        view._tools = self._tools
        view._sources = self._sources
        view._allowed = frozenset(names)
        view._hidden = self._hidden
        return view

    def register(self, tool: Tool, *, exposure: Exposure = Exposure.CORE) -> None:
        if tool.name in self._tools:
            raise ValueError(f"tool {tool.name} is already registered")
        self._tools[tool.name] = Entry(tool, exposure)

    def add_source(self, source: ToolSource, *, exposure: Exposure = Exposure.CORE) -> None:
        self._sources.append((source, exposure))

    def registered(self) -> frozenset[str]:
        """Names of the tools registered directly, not the ones sources provide."""
        return frozenset(self._tools)

    def pin(self, names: Iterable[str]) -> None:
        """Declare these tools, or every tool of these groups, as if they were core."""
        self._pinned = frozenset(names)

    def hide(self, names: Iterable[str]) -> None:
        """Keep these tools from the model: they are not declared, found or run, from the next
        model call on. Calling again replaces the set; an empty one shows every tool."""
        hidden = frozenset(names)
        if hidden != self._hidden:
            self._hidden = hidden
            self._revision += 1

    def fold(self, names: Iterable[str]) -> None:
        """Keep these tools runnable but never declared or found: another tool calls them."""
        self._folded = frozenset(names)
        self._revision += 1

    @property
    def revision(self) -> int:
        """Grows each time a deferred tool is loaded, so a run knows to declare it."""
        return self._revision

    def load(self, names: Iterable[str]) -> tuple[str, ...]:
        """Declare deferred tools from now on and return the ones that were not declared yet."""
        entries = self._entries()
        fresh = tuple(
            name
            for name in dict.fromkeys(names)
            if name not in self._loaded
            and not self._is_folded(name)
            and not (name in entries and self._declared(entries[name]))
        )
        if fresh:
            self._loaded.update(fresh)
            self._revision += 1
        return fresh

    def builtin(self, name: str) -> Tool | None:
        """The tool registered under this name itself, even when a source replaces it."""
        entry = self._tools.get(name)
        return entry.tool if entry is not None else None

    def get(self, name: str) -> Tool:
        entry = self._entries().get(name)
        if entry is None or not self._allowed_name(name):
            raise UnknownTool(f"unknown tool {name}")
        return entry.tool

    def schemas(self) -> tuple[ToolSchema, ...]:
        return tuple(
            entry.tool.schema()
            for entry in self._entries().values()
            if self._allowed_name(entry.tool.name) and self._declared(entry)
        )

    def guidelines(self) -> tuple[str, ...]:
        """The rules of the tools declared up front, for the system prompt. A tool loaded later
        brings none, so loading one never changes the prompt and its cache."""
        rules = (
            rule
            for entry in self._entries().values()
            if entry.exposure is Exposure.CORE
            for rule in getattr(entry.tool, "guidelines", ())
        )
        return tuple(dict.fromkeys(rules))

    def deferred(self) -> tuple[Entry, ...]:
        """Tools the model does not see yet: what tool_search searches."""
        return tuple(
            entry
            for entry in self._entries().values()
            if self._allowed_name(entry.tool.name)
            and not self._declared(entry)
            and not self._is_folded(entry.tool.name)
        )

    def runnable(self) -> tuple[Entry, ...]:
        """Every tool that can run, declared or not: what code calls as functions."""
        return tuple(
            entry for entry in self._entries().values() if self._allowed_name(entry.tool.name)
        )

    def prepare(self, call: ToolCallRequest, *, load: bool = True) -> PreparedCall:
        tool = self.get(call.name)
        # Calling a deferred tool by its exact name loads it: the gate still decides the call.
        # A call made from code leaves it where it was: the model reaches it through the code.
        if load:
            self.load((call.name,))
        return tool.prepare(call.args)

    def _entries(self) -> dict[str, Entry]:
        dynamic: dict[str, Entry] = {}
        for source, exposure in self._sources:
            for tool in source.tools():
                registered = self._tools.get(tool.name)
                if registered is None:
                    dynamic[tool.name] = Entry(tool, exposure)
                elif getattr(tool, "replaces", False):
                    # A tool that runs a registered one its own way keeps that one's exposure.
                    dynamic[tool.name] = Entry(tool, registered.exposure)
        return {**self._tools, **dynamic}

    def _allowed_name(self, name: str) -> bool:
        if name in self._hidden:
            return False
        return (
            self._allowed is None
            or name in self._allowed
            or ("mcp" in self._allowed and name.startswith("mcp__"))
        )

    def _is_folded(self, name: str) -> bool:
        # A sub-agent's view names its tools and calls them itself.
        return self._allowed is None and name in self._folded

    def _declared(self, entry: Entry) -> bool:
        name = entry.tool.name
        if self._is_folded(name):
            return False
        return (
            self._allowed is not None
            or entry.exposure is Exposure.CORE
            or name in self._loaded
            or name in self._pinned
            or entry.group in self._pinned
        )


def builtin_tools(shells: Shells | None = None) -> ToolRegistry:
    registry = ToolRegistry()
    shells = shells or Shells()
    core = (ReadTool(), GrepTool(), GlobTool(), LsTool(), EditTool(), WriteTool(), BashTool(shells))
    for tool in core:
        registry.register(tool)
    for tool in (MultiEditTool(), WebFetchTool(), BashOutputTool(shells), BashKillTool(shells)):
        registry.register(tool, exposure=Exposure.DEFERRED)
    return registry
