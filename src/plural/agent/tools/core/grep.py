import asyncio
import re
from dataclasses import dataclass
from fnmatch import fnmatchcase
from pathlib import Path
from typing import Final

from pydantic import Field

from plural.agent.tools.base import (
    Reach,
    ToolArgs,
    ToolCtx,
    ToolError,
    ToolResult,
    ToolSpec,
    TypedTool,
)
from plural.agent.tools.core.glob import WALK_LIMIT
from plural.agent.tools.truncation import truncate_head
from plural.protocol.models import ToolRisk

MAX_MATCHES: Final = 200
MAX_LINE_CHARS: Final = 300
BINARY_PROBE: Final = 8192
# How many files are read at the same time.
AT_ONCE: Final = 32


class GrepArgs(ToolArgs):
    pattern: str = Field(description="Python regular expression.")
    path: str = Field(default=".", description="File or directory to search.")
    include: str | None = Field(default=None, description="Optional glob filter on file names.")
    ignore_case: bool = False
    context: int = Field(
        default=0, ge=0, le=20, description="Lines to show before and after each match."
    )
    files_only: bool = Field(
        default=False,
        description="List only the files that match, with how many lines do: a first look.",
    )


class GrepTool(TypedTool[GrepArgs]):
    spec = ToolSpec(
        name="grep",
        description="Search file contents by regular expression.",
        risk=ToolRisk.READ,
        args_model=GrepArgs,
    )

    def subject(self, args: GrepArgs) -> str:
        return args.pattern

    def reach(self, args: GrepArgs) -> Reach | None:
        return Reach(args.path, write=False)

    async def run(self, args: GrepArgs, ctx: ToolCtx) -> ToolResult:
        try:
            regex = re.compile(args.pattern, re.IGNORECASE if args.ignore_case else 0)
        except re.error as error:
            raise ToolError(f"invalid pattern: {error}") from error
        base = ctx.workspace.resolve(args.path)
        files = [
            file
            for file in await ctx.backend.walk(base, limit=WALK_LIMIT)
            if args.include is None or fnmatchcase(file.name, args.include)
        ]

        async def search(file: Path) -> _Found:
            if ctx.workspace.is_denied(file):
                return _Found()
            data = await ctx.backend.read_file(file)
            # Decoding and matching a big file is CPU work: off the loop, so the room stays live.
            return await asyncio.to_thread(_search, data, regex, args.context)

        matches: list[str] = []
        # Every match is counted, the first ones shown: a model shown 200 of 5,000 without a word
        # takes them for all, and answers from the wrong part of a log.
        found = shown_matches = 0
        for start in range(0, len(files), AT_ONCE):
            batch = files[start : start + AT_ONCE]
            for file, result in zip(batch, await asyncio.gather(*map(search, batch)), strict=True):
                if not result.count:
                    continue
                found += result.count
                name = ctx.workspace.relative(file)
                if args.files_only:
                    matches.append(f"{name} ({result.count})")
                    continue
                for lines in result.places:
                    if shown_matches >= MAX_MATCHES:
                        break
                    if args.context and matches:
                        matches.append("--")
                    for number, line, hit in lines:
                        shown_matches += hit
                        matches.append(f"{name}{':' if hit else '-'}{number}: {line}")
        shown = truncate_head("\n".join(matches))
        if not args.files_only and found > shown_matches:
            shown += (
                f"\n[the first {shown_matches} of {found} matches; narrow the pattern, path or "
                "include, or run a shell command that filters and sorts them]"
            )
        return ToolResult(shown or "(no matches)")


# A line that is shown: its number, its text, and whether it matches or only stands beside one.
_Line = tuple[int, str, bool]


@dataclass(frozen=True, slots=True)
class _Found:
    """How many lines of one file match, and the first of them, in runs with what is around."""

    count: int = 0
    places: tuple[tuple[_Line, ...], ...] = ()


def _search(data: bytes, regex: re.Pattern[str], context: int) -> _Found:
    """Nothing for a binary."""
    if b"\0" in data[:BINARY_PROBE]:
        return _Found()
    lines = data.decode(errors="replace").splitlines()
    hits = [index for index, line in enumerate(lines) if regex.search(line)]
    places: list[tuple[_Line, ...]] = []
    shown = set(hits)
    end = -1
    run: list[_Line] = []
    for hit in hits[:MAX_MATCHES]:
        first, last = max(hit - context, 0), min(hit + context, len(lines) - 1)
        if run and first > end + 1:
            places.append(tuple(run))
            run = []
        for index in range(max(first, end + 1), last + 1):
            run.append((index + 1, lines[index][:MAX_LINE_CHARS], index in shown))
        end = last
    if run:
        places.append(tuple(run))
    return _Found(len(hits), tuple(places))
