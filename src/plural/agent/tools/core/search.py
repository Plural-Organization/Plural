"""The search behind `grep`, in a process of its own: a pattern can take longer than anyone waits
(`(a+)+b`), and Python matches it without letting any other thread of the process run.

Standard library only, so that it starts in a few hundredths of a second."""

import asyncio
import faulthandler
import json
import os
import re
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Final

from plural.agent.sandbox.files import MAX_READ_BYTES, open_file

MAX_MATCHES: Final = 200
MAX_LINE_CHARS: Final = 300
BINARY_PROBE: Final = 8192
# How long one search may take.
LIMIT_S: Final = 60
# What the frozen host is started with to be the search.
FROZEN_FLAG: Final = "--search-files"

# A line that is shown: its number, its text, and whether it matches or only stands beside one.
Line = tuple[int, str, bool]


@dataclass(frozen=True, slots=True)
class Search:
    pattern: str
    ignore_case: bool
    context: int
    files: Sequence[str]


@dataclass(frozen=True, slots=True)
class Found:
    # Why the pattern is not one.
    error: str | None = None
    # By the file's place in `files`: how many of its lines match, and the first of them, in runs
    # with what is around.
    files: Sequence[tuple[int, int, Sequence[Sequence[Line]]]] = ()
    unread: int = 0


class TooSlow(Exception):
    pass


async def search(what: Search) -> Found:
    process = await asyncio.create_subprocess_exec(
        *_command(),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        asked = json.dumps(asdict(what)).encode()
        out, _ = await asyncio.wait_for(process.communicate(asked), LIMIT_S)
    except TimeoutError as error:
        raise TooSlow from error
    finally:
        if process.returncode is None:
            process.kill()
            await asyncio.shield(process.wait())
    if process.returncode:
        raise OSError(f"the search ended with code {process.returncode}")
    return Found(**json.loads(out))


def _command() -> tuple[str, ...]:
    if getattr(sys, "frozen", False):
        return sys.executable, FROZEN_FLAG
    # -P: a folder the host was started in is not where its code comes from.
    return sys.executable, "-P", "-m", __name__


def main() -> None:
    # A host that was killed cannot stop its search. This ends it from outside the interpreter,
    # which a slow pattern does not let run.
    with open(os.devnull, "w") as nowhere:
        faulthandler.dump_traceback_later(LIMIT_S + 5, exit=True, file=nowhere)
        found = _search(Search(**json.loads(sys.stdin.buffer.read())))
        sys.stdout.buffer.write(json.dumps(asdict(found)).encode())
        sys.stdout.buffer.flush()
        faulthandler.cancel_dump_traceback_later()


def _search(what: Search) -> Found:
    try:
        regex = re.compile(what.pattern, re.IGNORECASE if what.ignore_case else 0)
    except (re.error, OverflowError, RecursionError) as error:
        return Found(error=str(error))
    files: list[tuple[int, int, Sequence[Sequence[Line]]]] = []
    unread = 0
    room = MAX_MATCHES
    for index, file in enumerate(what.files):
        try:
            lines = _lines(Path(file))
        except (OSError, ValueError):
            unread += 1
            continue
        hits = [number for number, line in enumerate(lines) if regex.search(line)]
        if hits:
            places = _places(lines, hits, what.context, room)
            room -= sum(hit for place in places for _, _, hit in place)
            files.append((index, len(hits), places))
    return Found(files=files, unread=unread)


def _lines(path: Path) -> list[str]:
    """None of a binary."""
    with open_file(path) as file:
        head = file.read(BINARY_PROBE)
        if b"\0" in head:
            return []
        data = head + file.read(MAX_READ_BYTES)
    return data.decode(errors="replace").splitlines()


def _places(lines: list[str], hits: list[int], context: int, room: int) -> list[list[Line]]:
    places: list[list[Line]] = []
    shown = set(hits)
    end = -1
    for hit in hits:
        if hit <= end:
            continue
        if room <= 0:
            break
        first, last = max(hit - context, 0), min(hit + context, len(lines) - 1)
        if not places or first > end + 1:
            places.append([])
        for index in range(max(first, end + 1), last + 1):
            places[-1].append((index + 1, lines[index][:MAX_LINE_CHARS], index in shown))
            room -= index in shown
        end = last
    return places


if __name__ == "__main__":
    main()
