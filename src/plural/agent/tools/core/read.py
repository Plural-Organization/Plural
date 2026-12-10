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
from plural.agent.tools.truncation import MAX_LINES, OUTPUT_PREFIX, READ_MAX_BYTES, fit
from plural.protocol.models import ToolRisk


class ReadArgs(ToolArgs):
    path: str = Field(
        description="File path relative to the workspace root, absolute outside it, or output:N."
    )
    offset: int = Field(default=0, ge=0, description="Zero-based first line.")
    limit: int = Field(default=MAX_LINES, ge=1, le=MAX_LINES, description="Maximum lines.")


class ReadTool(TypedTool[ReadArgs]):
    spec = ToolSpec(
        name="read",
        description="Read a text file from the workspace with line numbers.",
        risk=ToolRisk.READ,
        args_model=ReadArgs,
        guidelines=("Read a file before you change it, and again if it changed since.",),
    )

    def subject(self, args: ReadArgs) -> str:
        return args.path

    def reach(self, args: ReadArgs) -> Reach | None:
        return None if args.path.startswith(OUTPUT_PREFIX) else Reach(args.path, write=False)

    async def run(self, args: ReadArgs, ctx: ToolCtx) -> ToolResult:
        if args.path.startswith(OUTPUT_PREFIX):
            text = ctx.outputs.get(args.path)
            if text is None:
                raise ToolError(f"{args.path} is no longer kept; run the command again")
            return _numbered(text.splitlines(), args)
        path = ctx.workspace.resolve(args.path)
        data = await ctx.backend.read_file(path)
        ctx.stamps.record(path, data)
        return _numbered(data.decode(errors="replace").splitlines(), args)


def _numbered(lines: list[str], args: ReadArgs) -> ToolResult:
    numbered = [
        f"{args.offset + i + 1:>6}  {line}"
        for i, line in enumerate(lines[args.offset : args.offset + args.limit])
    ]
    # Cut whole lines, so the note below says where the next read starts.
    window = fit(numbered, READ_MAX_BYTES)
    if not window and numbered:
        # One line longer than all of it (minified code): its start.
        window = [numbered[0].encode()[:READ_MAX_BYTES].decode(errors="ignore")]
    shown = "\n".join(window)
    end = args.offset + len(window)
    if end < len(lines):
        # A model that is not told the file goes on takes what it saw for all of it.
        shown += (
            f"\n[lines {args.offset + 1}-{end} of {len(lines)}; "
            f"read on with offset={end}, or search the file with grep]"
        )
    elif not window and lines:
        shown = f"(offset {args.offset} is past the end: the file has {len(lines)} lines)"
    return ToolResult(shown or "(empty file)")
