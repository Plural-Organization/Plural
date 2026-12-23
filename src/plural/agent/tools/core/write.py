from pydantic import Field

from plural.agent.tools.base import Reach, ToolArgs, ToolCtx, ToolResult, ToolSpec, TypedTool
from plural.agent.tools.diffs import (
    as_windows_lines,
    current_bytes,
    unified_diff,
    windows_lines,
)
from plural.protocol.models import ToolRisk


class WriteArgs(ToolArgs):
    path: str = Field(description="File path relative to the workspace root.")
    content: str = Field(description="Full new file content.")


class WriteTool(TypedTool[WriteArgs]):
    spec = ToolSpec(
        name="write",
        description=(
            "Create or overwrite a file in the workspace. Prefer edit for changes to an "
            "existing file."
        ),
        risk=ToolRisk.WRITE,
        args_model=WriteArgs,
        guidelines=("Use write only for new files or full rewrites.",),
    )

    def subject(self, args: WriteArgs) -> str:
        return args.path

    def reach(self, args: WriteArgs) -> Reach | None:
        return Reach(args.path, write=True)

    async def run(self, args: WriteArgs, ctx: ToolCtx) -> ToolResult:
        path = ctx.workspace.resolve(args.path, write=True)
        async with ctx.locks(path):
            existing = await current_bytes(ctx, path)
            ctx.stamps.check(path, existing)
            # Only shown: a file that is not in UTF-8 can be replaced as any other.
            before = existing.decode(errors="replace") if existing is not None else ""
            after = as_windows_lines(args.content) if windows_lines(before) else args.content
            await ctx.write_file(path, existing, after.encode())
        relative = ctx.workspace.relative(path)
        diff = unified_diff(relative, before, after)
        problems = await ctx.problems(path, before, after)
        return ToolResult(f"Wrote {relative}\n{diff}{problems}", diff=diff, aside=problems)
