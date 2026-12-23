import asyncio

from pydantic import Field

from plural.agent.tools.base import Reach, ToolArgs, ToolCtx, ToolResult, ToolSpec, TypedTool
from plural.agent.tools.core.glob import open_to
from plural.agent.tools.truncation import truncate_head
from plural.protocol.models import ToolRisk


class LsArgs(ToolArgs):
    path: str = Field(
        default=".", description="Directory relative to the workspace root, or absolute outside it."
    )


class LsTool(TypedTool[LsArgs]):
    spec = ToolSpec(
        name="ls",
        description="List a directory in the workspace.",
        risk=ToolRisk.READ,
        args_model=LsArgs,
    )

    def subject(self, args: LsArgs) -> str:
        return args.path

    def reach(self, args: LsArgs) -> Reach | None:
        return Reach(args.path, write=False)

    async def run(self, args: LsArgs, ctx: ToolCtx) -> ToolResult:
        path = ctx.workspace.resolve(args.path)
        entries = await ctx.backend.list_dir(path)
        listed = [path / entry.name for entry in entries]
        shown = set(await asyncio.to_thread(open_to, ctx, listed))
        lines = [
            f"{entry.name}/" if entry.is_dir else entry.name
            for entry, file in zip(entries, listed, strict=True)
            if file in shown
        ]
        return ToolResult(truncate_head("\n".join(lines)) or "(empty)")
