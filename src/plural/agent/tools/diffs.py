import difflib
from pathlib import Path

from plural.agent.tools.base import ToolCtx


def unified_diff(path: str, before: str, after: str) -> str:
    return "".join(
        difflib.unified_diff(
            before.splitlines(keepends=True),
            after.splitlines(keepends=True),
            fromfile=f"a/{path}",
            tofile=f"b/{path}",
        )
    )


def windows_lines(text: str) -> bool:
    """Whether every line ends in \\r\\n. `read` shows lines without their ends, so a model writes
    \\n; the file keeps its own."""
    return 0 < text.count("\n") == text.count("\r\n")


def as_windows_lines(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\n", "\r\n")


async def current_bytes(ctx: ToolCtx, path: Path) -> bytes | None:
    try:
        return await ctx.backend.read_file(path)
    except FileNotFoundError:
        return None
