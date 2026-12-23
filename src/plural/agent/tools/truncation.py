from collections import OrderedDict
from typing import Final

MAX_BYTES: Final = 50_000
# A file is read whole up to about 25k tokens, as Claude Code's Read does: each extra part is a
# step that re-reads the whole conversation, which costs more than the part itself.
READ_MAX_BYTES: Final = 100_000
# What run_code returns holds a whole read and what the code says around it.
CODE_MAX_BYTES: Final = READ_MAX_BYTES + 4_000
MAX_LINES: Final = 2000
OUTPUT_PREFIX: Final = "output:"
# A kept output is read on by lines, so a longer one is broken up.
MAX_KEPT_LINE: Final = 10_000
OUTPUTS_KEPT: Final = 20
MAX_KEPT_BYTES: Final = 5_000_000


class FullOutputs:
    """Outputs too long for a tool result, kept for the session so the model can page through
    them with read instead of running the command again."""

    def __init__(self) -> None:
        self._kept: OrderedDict[str, str] = OrderedDict()
        self._count = 0

    def keep(self, text: str) -> str:
        self._count += 1
        ref = f"{OUTPUT_PREFIX}{self._count}"
        if any(len(line) > MAX_KEPT_LINE for line in text.splitlines()):
            text = "\n".join(
                line[at : at + MAX_KEPT_LINE]
                for line in text.splitlines()
                for at in range(0, len(line) or 1, MAX_KEPT_LINE)
            )
        self._kept[ref] = text.encode()[-MAX_KEPT_BYTES:].decode(errors="ignore")
        while len(self._kept) > OUTPUTS_KEPT:
            self._kept.popitem(last=False)
        return ref

    def get(self, ref: str) -> str | None:
        return self._kept.get(ref)


def truncate_head(
    text: str,
    *,
    max_lines: int = MAX_LINES,
    max_bytes: int = MAX_BYTES,
    full: FullOutputs | None = None,
) -> str:
    lines = text.splitlines()
    kept = fit(lines[:max_lines], max_bytes)
    if kept == lines:
        return "\n".join(kept)
    return "\n".join(kept) + "\n" + _note(text, lines, kept, cut=kept[:1] != lines[:1], full=full)


def truncate_tail(
    text: str,
    *,
    max_lines: int = MAX_LINES,
    max_bytes: int = MAX_BYTES,
    full: FullOutputs | None = None,
) -> str:
    lines = text.splitlines()
    kept = fit(lines[-max_lines:][::-1], max_bytes, ends=True)[::-1]
    if kept == lines:
        return "\n".join(kept)
    return _note(text, lines, kept, cut=kept[-1:] != lines[-1:], full=full) + "\n" + "\n".join(kept)


def _note(
    text: str, lines: list[str], kept: list[str], *, cut: bool, full: FullOutputs | None
) -> str:
    dropped = len(lines) - len(kept)
    parts = [f"{dropped} lines"] if dropped else []
    if cut:
        parts.append("one long line")
    where = (
        f"; the whole output is {full.keep(text)}{', long lines broken up' if cut else ''}, read "
        "it with offset and limit"
        if full is not None
        else ""
    )
    return f"[truncated {' and '.join(parts)}{where}]"


def fit(lines: list[str], max_bytes: int, *, ends: bool = False) -> list[str]:
    """The lines that fit, whole. When not even the first does, as much of it as does: its start,
    or its end for a caller that keeps the end of a text."""
    kept: list[str] = []
    size = 0
    for line in lines:
        data = line.encode()
        size += len(data) + 1
        if size > max_bytes:
            if not kept:
                part = data[-max_bytes:] if ends else data[:max_bytes]
                kept.append(part.decode(errors="ignore"))
            break
        kept.append(line)
    return kept
