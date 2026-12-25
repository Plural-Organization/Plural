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
from plural.agent.tools.diffs import as_windows_lines, unified_diff, windows_lines
from plural.protocol.models import ToolRisk


class Replacement(ToolArgs):
    old: str = Field(min_length=1, description="Exact text to replace.")
    new: str = Field(description="Replacement text.")
    replace_all: bool = Field(
        default=False,
        description="Replace every occurrence. Without it the text must occur exactly once.",
    )


class EditArgs(Replacement):
    path: str = Field(description="File path relative to the workspace root.")


def replace(text: str, edit: Replacement) -> str:
    old, new = edit.old, edit.new
    # In a file with both kinds of ends, only what is not found as it was written.
    if windows_lines(text) or ("\r\n" in text and old not in text):
        old, new = as_windows_lines(old), as_windows_lines(new)
    occurrences = text.count(old)
    if occurrences == 0:
        raise ToolError(f"old text was not found{_near(text, edit.old)}")
    if occurrences > 1 and not edit.replace_all:
        raise ToolError(
            f"old text matches {occurrences} times; add context to make it unique "
            "or set replace_all"
        )
    return text.replace(old, new, -1 if edit.replace_all else 1)


def _near(text: str, old: str) -> str:
    """Where the text is with other spaces: the usual miss, cheaper to say than to read again."""
    wanted = [line.strip() for line in old.strip("\n").splitlines()]
    lines = [line.strip() for line in text.splitlines()]
    if not any(wanted):
        return ""
    for start in range(len(lines) - len(wanted) + 1):
        if lines[start : start + len(wanted)] == wanted:
            return (
                f"; lines {start + 1}-{start + len(wanted)} differ from it only in indentation or "
                "spaces at the ends: copy them as they are in the file"
            )
    return ""


def replace_each(text: str, edits: tuple[Replacement, ...]) -> str:
    for index, edit in enumerate(edits, start=1):
        try:
            text = replace(text, edit)
        except ToolError as error:
            prefix = f"edit {index}: " if len(edits) > 1 else ""
            raise ToolError(f"{prefix}{error}; nothing was changed") from None
    return text


async def apply(ctx: ToolCtx, raw_path: str, edits: tuple[Replacement, ...]) -> ToolResult:
    path = ctx.workspace.resolve(raw_path, write=True)
    async with ctx.locks(path):
        data = await ctx.backend.read_file(path)
        ctx.stamps.check(path, data)
        before = data.decode()
        after = replace_each(before, edits)
        await ctx.write_file(path, data, after.encode())
    diff = unified_diff(ctx.workspace.relative(path), before, after)
    problems = await ctx.problems(path, before, after)
    return ToolResult(diff + problems, diff=diff, aside=problems)


class EditTool(TypedTool[EditArgs]):
    spec = ToolSpec(
        name="edit",
        description="Replace exact text in a file. Read the file first.",
        risk=ToolRisk.WRITE,
        args_model=EditArgs,
        guidelines=("Change an existing file with edit, or multi_edit for several changes.",),
    )

    def subject(self, args: EditArgs) -> str:
        return args.path

    def reach(self, args: EditArgs) -> Reach | None:
        return Reach(args.path, write=True)

    async def run(self, args: EditArgs, ctx: ToolCtx) -> ToolResult:
        return await apply(ctx, args.path, (args,))
