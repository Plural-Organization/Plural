import asyncio
from dataclasses import replace
from pathlib import Path
from typing import Final

from pydantic import Field

from plural.agent.media import SHOWN, image_type, picture, text_encoding
from plural.agent.providers.base import PDF, DocumentType, ImageType
from plural.agent.tools.base import (
    Reach,
    ToolArgs,
    ToolCtx,
    ToolError,
    ToolResult,
    ToolSpec,
    TypedTool,
)
from plural.agent.tools.core.notebook import notebook
from plural.agent.tools.truncation import MAX_LINES, OUTPUT_PREFIX, READ_MAX_BYTES, fit
from plural.protocol.models import ToolRisk

# What the providers take for one picture and one request.
MAX_IMAGE_BYTES: Final = 3_750_000
MAX_PDF_BYTES: Final = 10_000_000
MAX_IMAGE_SIDE: Final = 8_000


class ReadArgs(ToolArgs):
    path: str = Field(
        description="File path relative to the workspace root, absolute outside it, or output:N."
    )
    offset: int = Field(default=0, ge=0, description="Zero-based first line.")
    limit: int = Field(default=MAX_LINES, ge=1, le=MAX_LINES, description="Maximum lines.")


class ReadTool(TypedTool[ReadArgs]):
    spec = ToolSpec(
        name="read",
        description=(
            "Read a file from the workspace: text with line numbers, a picture (PNG, JPEG, GIF, "
            "WebP) or a PDF as you would see it, a Jupyter notebook cell by cell."
        ),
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
        relative = ctx.workspace.relative(path)
        data = await ctx.backend.read_file(path)
        ctx.stamps.record(path, data)
        # A big file is work, and the room goes on meanwhile.
        return await asyncio.to_thread(self._shown, args, path, relative, data)

    def _shown(self, args: ReadArgs, path: Path, relative: str, data: bytes) -> ToolResult:
        if (kind := image_type(data)) is not None:
            # shortcut: only a PNG says its size here, as screenshots are; add the others if they
            # come up. The provider refuses those, and they are dropped with every other picture.
            width, height = _png_size(data) if kind == "image/png" else (0, 0)
            if max(width, height) > MAX_IMAGE_SIDE:
                raise ToolError(
                    f"{relative} is {width:,} by {height:,} pixels, and a picture that can be "
                    f"shown has at most {MAX_IMAGE_SIDE:,} a side. Make a smaller copy with a "
                    "command, or cut it into parts"
                )
            return _shown("image", relative, data, kind, MAX_IMAGE_BYTES)
        if data.startswith(b"%PDF-"):
            return _shown("PDF", relative, data, PDF, MAX_PDF_BYTES)
        if path.suffix == ".ipynb" and (cells := notebook(data)) is not None:
            text, pictures = cells
            return replace(_numbered(text.splitlines(), args), images=pictures)
        encoding = text_encoding(data)
        if encoding is None:
            return ToolResult(f"({relative} is a binary file of {len(data):,} bytes)")
        # A mark at the start of the file is kept: an edit has to match what is there.
        kept = "utf-8" if encoding == "utf-8-sig" else encoding
        return _numbered(data.decode(kept, errors="replace").splitlines(), args)


def _png_size(data: bytes) -> tuple[int, int]:
    return int.from_bytes(data[16:20]), int.from_bytes(data[20:24])


def _shown(
    what: str, name: str, data: bytes, kind: ImageType | DocumentType, limit: int
) -> ToolResult:
    if len(data) > limit:
        raise ToolError(
            f"{name} is {len(data):,} bytes; the largest {what} that can be shown is {limit:,}. "
            "Make a smaller copy with a command, or take the part you need"
        )
    return ToolResult(
        f"[{what} {name}, {len(data):,} bytes, {SHOWN}]", images=(picture(data, kind),)
    )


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
