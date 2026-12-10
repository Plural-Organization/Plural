import os
from typing import Final

from pydantic import Field

from plural.agent.tools.base import ToolArgs, ToolCtx, ToolResult, ToolSpec, TypedTool
from plural.agent.tools.streaming import LineStream
from plural.agent.tools.truncation import truncate_tail
from plural.protocol.models import ToolRisk

SAFE_ENV_KEYS: Final = ("PATH", "HOME", "LANG", "LC_ALL", "TERM", "USER", "SHELL", "TMPDIR")


def sandbox_env() -> dict[str, str]:
    return {key: value for key in SAFE_ENV_KEYS if (value := os.environ.get(key)) is not None}


class BashArgs(ToolArgs):
    command: str = Field(min_length=1, description="Shell command run in the workspace root.")
    timeout_s: float = Field(
        default=120, gt=0, le=600, description="Timeout in seconds (default 120, at most 600)."
    )
    # Shown in the room in place of the command; approvals and policies still match the command.
    description: str = Field(
        default="",
        max_length=120,
        description=(
            "A few words on what the command does, in the language of the conversation, shown to "
            'the people in the room, e.g. "Pull the repositories" or "Run the tests".'
        ),
    )


class BashTool(TypedTool[BashArgs]):
    spec = ToolSpec(
        name="bash",
        description=(
            "Run a shell command in the workspace. Long output keeps its last lines and is kept "
            "whole for read."
        ),
        risk=ToolRisk.EXEC,
        args_model=BashArgs,
    )

    def subject(self, args: BashArgs) -> str:
        return args.command

    async def run(self, args: BashArgs, ctx: ToolCtx) -> ToolResult:
        stream = LineStream(ctx.emit)
        try:
            result = await ctx.backend.run(
                args.command,
                cwd=ctx.workspace.root,
                env=sandbox_env(),
                timeout=args.timeout_s,
                on_output=stream.feed,
            )
        finally:
            stream.flush()
        body = truncate_tail(result.output, full=None if result.omitted_bytes else ctx.outputs)
        if result.omitted_bytes:
            notice = f"[output truncated: {result.omitted_bytes} bytes omitted]"
            body = f"{notice}\n{body}" if body else notice
        if result.timed_out:
            notice = (
                f"[command timed out after {args.timeout_s:g}s and was stopped; for long waits, "
                "poll with a short command instead of --watch]"
            )
            return ToolResult(f"{body}\n{notice}" if body else notice, is_error=True)
        return ToolResult(f"{body}\n[exit {result.exit_code}]", is_error=result.exit_code != 0)
