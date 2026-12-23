import asyncio
from fnmatch import fnmatchcase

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
from plural.agent.tools.core.glob import WALK_LIMIT, open_to
from plural.agent.tools.core.search import LIMIT_S, Search, TooSlow, search
from plural.agent.tools.truncation import truncate_head
from plural.protocol.models import ToolRisk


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
        base = ctx.workspace.resolve(args.path)
        named = [
            file
            for file in await ctx.backend.walk(base, limit=WALK_LIMIT)
            if args.include is None or fnmatchcase(file.name, args.include)
        ]
        files = await asyncio.to_thread(open_to, ctx, named)
        try:
            found = await search(
                Search(args.pattern, args.ignore_case, args.context, [str(file) for file in files])
            )
        except TooSlow as error:
            raise ToolError(
                f"the search took longer than {LIMIT_S} seconds and was stopped; use a simpler "
                "pattern, without a repeat inside a repeat, or a narrower path or include"
            ) from error
        if found.error is not None:
            raise ToolError(f"invalid pattern: {found.error}")
        matches: list[str] = []
        # Every match is counted, the first ones shown: a model shown 200 of 5,000 without a word
        # takes them for all, and answers from the wrong part of a log.
        total = shown_matches = 0
        for index, count, places in found.files:
            total += count
            name = ctx.workspace.relative(files[index])
            if args.files_only:
                matches.append(f"{name} ({count})")
                continue
            for lines in places:
                if args.context and matches:
                    matches.append("--")
                for number, line, hit in lines:
                    shown_matches += hit
                    matches.append(f"{name}{':' if hit else '-'}{number}: {line}")
        shown = truncate_head("\n".join(matches)) or "(no matches)"
        if not args.files_only and total > shown_matches:
            shown += (
                f"\n[the first {shown_matches} of {total} matches; narrow the pattern, path or "
                "include, or run a shell command that filters and sorts them]"
            )
        if found.unread:
            shown += f"\n[not searched, too large or unreadable: {found.unread}]"
        return ToolResult(shown)
