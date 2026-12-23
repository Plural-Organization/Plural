import asyncio
import json
import os
import subprocess
import sys
from dataclasses import asdict, replace
from pathlib import Path

import pytest
from pydantic import JsonValue
from tests.system_env import full_disk, unix_only

from plural.agent.sandbox import local
from plural.agent.sandbox.base import PathDenied, PathOutsideWorkspace, Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import ToolArgs, ToolCtx, ToolError, args_schema
from plural.agent.tools.core import search
from plural.agent.tools.registry import ToolRegistry, builtin_tools
from plural.agent.tools.truncation import OUTPUTS_KEPT, FullOutputs, truncate_head, truncate_tail


@pytest.fixture
def ctx(tmp_path: Path) -> ToolCtx:
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "app.py").write_text("print('hello')\nvalue = 1\n")
    (tmp_path / ".env").write_text("SECRET=1\n")
    return ToolCtx(workspace=Workspace.at(tmp_path), backend=LocalBackend())


async def run(ctx: ToolCtx, name: str, **args: str | float | bool) -> str:
    return await run_on(builtin_tools(), ctx, name, **args)


async def run_on(tools: ToolRegistry, ctx: ToolCtx, name: str, **args: str | float | bool) -> str:
    prepared = tools.get(name).prepare(args)
    return (await prepared.execute(ctx)).content


async def test_read_and_ls(ctx: ToolCtx) -> None:
    assert "print('hello')" in await run(ctx, "read", path="src/app.py")
    listing = await run(ctx, "ls", path=".")
    assert "src/" in listing
    assert ".env" not in listing


async def test_workspace_boundaries(ctx: ToolCtx) -> None:
    with pytest.raises(PathOutsideWorkspace):
        await run(ctx, "read", path="../outside.txt")
    with pytest.raises(PathDenied):
        await run(ctx, "read", path=".env")


async def test_search_skips_links_that_leave_the_workspace(ctx: ToolCtx, tmp_path: Path) -> None:
    outside = tmp_path.parent / f"{tmp_path.name}-outside.txt"
    outside.write_text("needle-secret\n")
    (tmp_path / "notes.txt").symlink_to(outside)
    (tmp_path / "own.txt").symlink_to(tmp_path / "src" / "app.py")
    assert "needle-secret" not in await run(ctx, "grep", pattern="needle")
    assert "notes.txt" not in await run(ctx, "glob", pattern="*.txt")
    assert "own.txt" in await run(ctx, "glob", pattern="*.txt")


async def test_edit_requires_unique_match(ctx: ToolCtx) -> None:
    diff = await run(ctx, "edit", path="src/app.py", old="value = 1", new="value = 2")
    assert "+value = 2" in diff
    with pytest.raises(ToolError):
        await run(ctx, "edit", path="src/app.py", old="missing", new="x")


async def test_a_miss_by_indentation_says_where_the_text_is(ctx: ToolCtx) -> None:
    (ctx.workspace.root / "src" / "deep.py").write_text("def f():\n        if x:\n        go()\n")
    with pytest.raises(ToolError, match="lines 2-3 differ from it only in indentation"):
        await run(ctx, "edit", path="src/deep.py", old="    if x:\n    go()", new="go()")


async def test_grep_shows_what_is_around_a_match_or_only_the_files(ctx: ToolCtx) -> None:
    lines = [f"line {number}" for number in range(1, 21)]
    lines[4] = lines[6] = lines[15] = "needle"
    (ctx.workspace.root / "long.txt").write_text("\n".join(lines))
    around = await run(ctx, "grep", pattern="needle", context=1)
    assert around.splitlines() == [
        "long.txt-4: line 4",
        "long.txt:5: needle",
        "long.txt-6: line 6",
        "long.txt:7: needle",
        "long.txt-8: line 8",
        "--",
        "long.txt-15: line 15",
        "long.txt:16: needle",
        "long.txt-17: line 17",
    ]
    assert await run(ctx, "grep", pattern="needle", files_only=True) == "long.txt (3)"


async def test_edit_replace_all(ctx: ToolCtx) -> None:
    (ctx.workspace.root / "src" / "names.py").write_text("a = 1\nb = a\nc = a\n")
    with pytest.raises(ToolError, match="matches 3 times"):
        await run(ctx, "edit", path="src/names.py", old="a", new="x")
    await run(ctx, "edit", path="src/names.py", old="a", new="x", replace_all=True)
    assert (ctx.workspace.root / "src" / "names.py").read_text() == "x = 1\nb = x\nc = x\n"


async def test_multi_edit_applies_all_or_nothing(ctx: ToolCtx) -> None:
    target = ctx.workspace.root / "src" / "app.py"
    edits: list[JsonValue] = [
        {"old": "hello", "new": "hi"},
        {"old": "value = 1", "new": "value = 2"},
    ]
    prepared = builtin_tools().get("multi_edit").prepare({"path": "src/app.py", "edits": edits})
    result = await prepared.execute(ctx)
    assert "+value = 2" in result.content
    assert target.read_text() == "print('hi')\nvalue = 2\n"

    broken: list[JsonValue] = [{"old": "hi", "new": "hey"}, {"old": "missing", "new": "x"}]
    prepared = builtin_tools().get("multi_edit").prepare({"path": "src/app.py", "edits": broken})
    with pytest.raises(ToolError, match="edit 2: old text was not found; nothing was changed"):
        await prepared.execute(ctx)
    assert target.read_text() == "print('hi')\nvalue = 2\n"


async def test_a_file_changed_after_reading_is_not_overwritten(ctx: ToolCtx) -> None:
    target = ctx.workspace.root / "src" / "app.py"
    await run(ctx, "read", path="src/app.py")
    target.write_text("print('changed by a teammate')\nvalue = 1\n")
    with pytest.raises(ToolError, match="changed since you last read it"):
        await run(ctx, "edit", path="src/app.py", old="value = 1", new="value = 2")
    with pytest.raises(ToolError, match="changed since you last read it"):
        await run(ctx, "write", path="src/app.py", content="x\n")

    await run(ctx, "read", path="src/app.py")
    await run(ctx, "edit", path="src/app.py", old="value = 1", new="value = 2")
    await run(ctx, "edit", path="src/app.py", old="value = 2", new="value = 3")
    assert target.read_text().endswith("value = 3\n")


@unix_only
async def test_a_change_the_disk_has_no_room_for_leaves_the_file(ctx: ToolCtx) -> None:
    target = ctx.workspace.root / "src" / "app.py"
    target.write_text("value = 1\n" * 1000)
    with full_disk(), pytest.raises(OSError, match="too large"):
        await run(ctx, "edit", path="src/app.py", old="1", new="2", replace_all=True)
    with full_disk(), pytest.raises(OSError, match="too large"):
        await run(ctx, "write", path="src/app.py", content="value = 2\n" * 1000)
    assert target.read_text() == "value = 1\n" * 1000


async def test_write_grep_glob(ctx: ToolCtx) -> None:
    await run(ctx, "write", path="docs/note.md", content="needle here\n")
    assert "docs/note.md:1" in await run(ctx, "grep", pattern="needle")
    assert "docs/note.md" in await run(ctx, "glob", pattern="*.md")


async def test_bash_has_clean_env(ctx: ToolCtx, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "should-not-leak")
    output = await run(ctx, "bash", command='echo "key=${ANTHROPIC_API_KEY:-none}"')
    assert "key=none" in output
    assert "[exit 0]" in output


async def test_a_slow_command_goes_on_in_the_background(ctx: ToolCtx) -> None:
    tools = builtin_tools()
    first = await run_on(
        tools, ctx, "bash", command="echo started; sleep 1; echo finished", timeout_s=0.3
    )
    assert "started" in first
    assert "in the background as bg_1" in first
    assert "timed out" not in first
    later = await run_on(tools, ctx, "bash_output", id="bg_1", wait_s=10)
    assert "finished" in later
    assert "started" not in later
    assert "[exit 0]" in later
    with pytest.raises(ToolError, match="no background command bg_1"):
        await run_on(tools, ctx, "bash_output", id="bg_1")


async def test_a_background_command_can_be_stopped(ctx: ToolCtx) -> None:
    tools = builtin_tools()
    started = await run_on(tools, ctx, "bash", command="echo up; sleep 30", run_in_background=True)
    assert started.startswith("[started; it goes on in the background as bg_1")
    assert "still running" in await run_on(tools, ctx, "bash_output", id="bg_1", wait_s=0.3)
    assert "[bg_1 stopped]" in await run_on(tools, ctx, "bash_kill", id="bg_1")


async def test_past_the_limit_a_slow_command_is_stopped(ctx: ToolCtx) -> None:
    tools = builtin_tools()
    for _ in range(8):
        await run_on(tools, ctx, "bash", command="sleep 30", run_in_background=True)
    output = await run_on(tools, ctx, "bash", command="echo started; sleep 30", timeout_s=0.3)
    assert "started" in output
    assert "timed out" in output
    for index in range(1, 9):
        await run_on(tools, ctx, "bash_kill", id=f"bg_{index}")


async def test_long_bash_output_is_kept_whole_for_read(ctx: ToolCtx) -> None:
    output = await run(ctx, "bash", command="seq 1 5000")
    assert output.startswith("[truncated 3000 lines; the whole output is output:1,")
    assert "\n5000\n" in output
    assert "\n1\n" not in output
    head = await run(ctx, "read", path="output:1", limit=3)
    assert head.splitlines()[:3] == ["     1  1", "     2  2", "     3  3"]
    # The model is told the output goes on, and where to read on.
    assert (
        head.splitlines()[3]
        == "[lines 1-3 of 5000; read on with offset=3, or search the file with grep]"
    )
    assert "3001  3001" in await run(ctx, "read", path="output:1", offset=3000, limit=1)


async def test_short_bash_output_is_not_kept(ctx: ToolCtx) -> None:
    assert not (await run(ctx, "bash", command="echo hi")).startswith("[truncated")
    with pytest.raises(ToolError, match="no longer kept"):
        await run(ctx, "read", path="output:1")


async def test_bash_reports_when_the_captured_output_is_truncated(
    ctx: ToolCtx, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(local, "MAX_CAPTURE_BYTES", 8)
    output = await run(ctx, "bash", command="printf '0123456789ab'")
    assert output == "[output truncated: 4 bytes omitted]\n456789ab\n[exit 0]"
    with pytest.raises(ToolError, match="no longer kept"):
        await run(ctx, "read", path="output:1")


def test_a_line_too_long_is_cut_where_the_output_is_not_wanted() -> None:
    assert truncate_head("first\n" + "x" * 90, max_bytes=20) == "first\n[truncated 1 lines]"
    cut = truncate_head("abcdef\nlast", max_bytes=4)
    assert cut == "abcd\n[truncated 1 lines and one long line]"
    assert truncate_tail("abcdef", max_bytes=4) == "[truncated one long line]\ncdef"
    assert truncate_tail("first\nlast", max_bytes=5) == "[truncated 1 lines]\nlast"


def test_only_the_latest_outputs_are_kept() -> None:
    outputs = FullOutputs()
    refs = [outputs.keep(str(n)) for n in range(OUTPUTS_KEPT + 1)]
    assert outputs.get(refs[0]) is None
    assert outputs.get(refs[-1]) == str(OUTPUTS_KEPT)


def test_tool_schemas_carry_no_titles() -> None:
    class Note(ToolArgs):
        title: str
        tags: tuple[str, ...] = ()

    schema = args_schema(Note)
    assert "title" not in schema
    assert set(schema["properties"]) == {"title", "tags"}
    assert all("title" not in field for field in schema["properties"].values())
    for tool in builtin_tools().schemas():
        assert '"title": "' not in json.dumps(tool.parameters)


async def test_a_search_with_more_matches_than_it_shows_says_so(ctx: ToolCtx) -> None:
    (ctx.workspace.root / "log.txt").write_text("".join(f"hit {n}\n" for n in range(450)))
    output = await run(ctx, "grep", pattern="hit")
    assert output.count("log.txt:") == 200
    assert output.endswith(
        "[the first 200 of 450 matches; narrow the pattern, path or include, "
        "or run a shell command that filters and sorts them]"
    )
    few = await run(ctx, "grep", pattern="hit 44[0-9]")
    assert "[the first" not in few


SLOW_PATTERN = r"(.+)+\x00"


async def test_a_search_that_would_never_end_is_stopped_and_holds_nobody_up(
    ctx: ToolCtx, monkeypatch: pytest.MonkeyPatch
) -> None:
    (ctx.workspace.root / "notes.txt").write_text("An ordinary line of an ordinary project.\n")
    monkeypatch.setattr(search, "LIMIT_S", 1)
    searching = asyncio.create_task(run(ctx, "grep", pattern=SLOW_PATTERN))
    turns = 0
    while not searching.done():
        await asyncio.sleep(0.01)
        turns += 1
    with pytest.raises(ToolError, match="simpler pattern"):
        await searching
    assert turns > 20


def test_a_search_left_alone_ends_itself() -> None:
    asked = search.Search(SLOW_PATTERN, False, 0, [__file__])
    code = (
        "from plural.agent.tools.core import search\nsearch.LIMIT_S = -4\nsearch.main()"  # In 1 s.
    )
    ended = subprocess.run(
        [sys.executable, "-c", code],
        input=json.dumps(asdict(asked)).encode(),
        capture_output=True,
        timeout=30,
    )
    assert (ended.returncode, ended.stdout) == (1, b"")


async def test_a_search_goes_past_what_cannot_be_read(ctx: ToolCtx) -> None:
    root = ctx.workspace.root
    (root / "a.txt").symlink_to("nowhere")
    (root / "film.bin").write_bytes(b"\0needle\n")
    with (root / "huge.log").open("wb") as file:
        file.write(b"needle\n")
        file.truncate(60_000_000)
    (root / "z.txt").write_text("needle\n")
    assert await run(ctx, "grep", pattern="needle") == (
        "z.txt:1: needle\n[not searched, too large or unreadable: 2]"
    )
    (root / "b.txt").symlink_to("b.txt")
    assert "z.txt:1: needle" in await run(ctx, "grep", pattern="needle")
    assert "z.txt" in await run(ctx, "glob", pattern="*.txt")


async def test_a_link_that_leads_to_itself_stops_no_tool(
    ctx: ToolCtx, monkeypatch: pytest.MonkeyPatch
) -> None:
    (ctx.workspace.root / "ok.txt").write_text("needle\n")
    (ctx.workspace.root / "round").write_text("")
    resolve = Path.resolve

    def as_python_312_does(self: Path, strict: bool = False) -> Path:
        if self.name == "round":
            raise RuntimeError("Symlink loop")
        return resolve(self, strict)

    monkeypatch.setattr(Path, "resolve", as_python_312_does)
    assert "ok.txt" in await run(ctx, "ls", path=".")
    assert "ok.txt" in await run(ctx, "glob", pattern="*.txt")
    assert "ok.txt:1" in await run(ctx, "grep", pattern="needle")


@unix_only
async def test_only_files_with_contents_are_read(ctx: ToolCtx) -> None:
    root = ctx.workspace.root
    os.mkfifo(root / "pipe")
    with pytest.raises(OSError, match="not a file with contents"):
        await asyncio.wait_for(run(ctx, "read", path="pipe"), 2)
    assert "(no matches)" in await run(ctx, "grep", pattern="x")
    # Outside the project: on Linux the name of an open file leads to the file itself.
    log = root.parent / f"{root.name}.log"
    log.write_text("private\n")
    opened = replace(ctx, workspace=ctx.workspace.granting(Path("/dev"), write=False))
    with log.open("rb") as held:
        for name in (f"/dev/fd/{held.fileno()}", "/dev/zero"):
            with pytest.raises((OSError, PathOutsideWorkspace)):
                await run(opened, "read", path=name)


async def test_a_file_too_large_to_read_at_once_says_what_to_do(ctx: ToolCtx) -> None:
    with (ctx.workspace.root / "huge.log").open("wb") as file:
        file.truncate(60_000_000)
    with pytest.raises(OSError, match="use a command that takes the part"):
        await run(ctx, "read", path="huge.log")


async def test_a_file_keeps_its_line_ends(ctx: ToolCtx) -> None:
    file = ctx.workspace.root / "a.bat"
    file.write_bytes(b"one\r\ntwo\r\nthree\r\n")
    await run(ctx, "edit", path="a.bat", old="one\ntwo\n", new="1\n2\n")
    await run(ctx, "edit", path="a.bat", old="three", new="3\r\n4\n5")
    assert file.read_bytes() == b"1\r\n2\r\n3\r\n4\r\n5\r\n"
    diff = await run(ctx, "write", path="a.bat", content="1\n2\nend\n")
    assert file.read_bytes() == b"1\r\n2\r\nend\r\n"
    assert "\n-1" not in diff
    # With both kinds in one file, nothing but the place that is changed.
    mixed = ctx.workspace.root / "mixed.txt"
    mixed.write_bytes(b"one\ntwo\r\nthree\r\nfour\n")
    await run(ctx, "edit", path="mixed.txt", old="two\nthree", new="2\n3")
    await run(ctx, "edit", path="mixed.txt", old="four\n", new="4\n5\n")
    assert mixed.read_bytes() == b"one\n2\r\n3\r\n4\n5\n"


async def test_a_file_in_another_encoding_can_be_replaced(ctx: ToolCtx) -> None:
    file = ctx.workspace.root / "old.txt"
    file.write_bytes("привет\n".encode("cp1251"))
    assert "+hello" in await run(ctx, "write", path="old.txt", content="hello\n")
    assert file.read_bytes() == b"hello\n"


async def test_reading_past_the_end_says_how_long_the_file_is(ctx: ToolCtx) -> None:
    (ctx.workspace.root / "short.txt").write_text("a\nb\n")
    assert await run(ctx, "read", path="short.txt", offset=10) == (
        "(offset 10 is past the end: the file has 2 lines)"
    )
    whole = await run(ctx, "read", path="short.txt")
    assert "[lines" not in whole


async def test_a_long_note_is_read_whole_in_one_go(ctx: ToolCtx) -> None:
    # 145 lines of 600 characters, about 88 KB: a meeting note, not a log.
    lines = [f"{index:03} " + "word " * 120 for index in range(145)]
    (ctx.workspace.root / "note.md").write_text("\n".join(lines))
    shown = await run(ctx, "read", path="note.md")
    assert "[lines" not in shown
    assert shown.rstrip().endswith(lines[-1].rstrip())
    twice = "\n".join(lines * 2)
    (ctx.workspace.root / "long.md").write_text(twice)
    first = await run(ctx, "read", path="long.md")
    shown_lines = first.count("\n")
    assert f"read on with offset={shown_lines}," in first
    (ctx.workspace.root / "min.js").write_text("x" * 300_000 + "\nend")
    assert "read on with offset=1," in await run(ctx, "read", path="min.js")


async def test_a_leading_double_star_also_matches_the_root(ctx: ToolCtx) -> None:
    (ctx.workspace.root / "top.py").write_text("")
    (ctx.workspace.root / "pkg").mkdir()
    (ctx.workspace.root / "pkg" / "deep.py").write_text("")
    everything = await run(ctx, "glob", pattern="**/*")
    assert "top.py" in everything
    assert "pkg/deep.py" in everything
    python = await run(ctx, "glob", pattern="**/*.py")
    assert set(python.split()) >= {"top.py", "pkg/deep.py"}
    assert set((await run(ctx, "glob", pattern="pkg/*.py")).split()) == {"pkg/deep.py"}
