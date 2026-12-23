"""Other agents' sessions (Claude Code, Codex) are found and continued as Plural sessions."""

import asyncio
import json
import os
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

import pytest
from tests.doubles import FakeProvider

from plural.agent_setup import AgentSetup
from plural.daemon.operations import Operations
from plural.daemon.rooms import Rooms
from plural.host.bootstrap import build_host
from plural.host.config import HostSettings
from plural.protocol.events import MessageEnded, ToolEnded, ToolStarted
from plural.protocol.hub import RoomVisibility
from plural.protocol.models import ToolRisk
from plural.security.secrets import Redactor
from plural.storage import imports
from plural.storage.imports import (
    Call,
    Exchange,
    Result,
    Turn,
    conversation,
    find,
    imported,
    mask_imported,
    write_session,
)
from plural.storage.sessions import fork_session, read_session, session_path
from plural.storage.sqlite_store import SqliteEventStore

NOW = datetime(2026, 12, 8, tzinfo=UTC)
NOTHING: dict[str, str] = {}


THROWAWAY = imports._THROWAWAY  # pyright: ignore[reportPrivateUsage]


@pytest.fixture(autouse=True)
def _pytest_folders_count(monkeypatch: pytest.MonkeyPatch) -> None:
    # pytest keeps its folders under /tmp (on a Mac, /private/tmp), which the listing passes over.
    monkeypatch.setattr(imports, "_THROWAWAY", ("/throwaway/",))


def lines(path: Path, *items: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(json.dumps(item) for item in items) + "\n")


def claude(home: Path, workspace: Path) -> None:
    lines(
        home / ".claude/projects/-work-app/abc.jsonl",
        {
            "type": "user",
            "cwd": str(workspace),
            "message": {"content": "<command-name>/clear</command-name>"},
        },
        {"type": "user", "cwd": str(workspace), "message": {"content": "fix the login bug"}},
        {
            "type": "assistant",
            "message": {
                "content": [
                    {"type": "thinking", "thinking": "hm"},
                    {
                        "type": "tool_use",
                        "id": "toolu_1",
                        "name": "Bash",
                        "input": {"command": "npm test"},
                    },
                ]
            },
        },
        {
            "type": "user",
            "message": {
                "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "ok"}]
            },
        },
        {
            "type": "assistant",
            "message": {"content": [{"type": "text", "text": "Fixed: the token was stale."}]},
        },
        {"type": "user", "isCompactSummary": True, "message": {"content": "Summary of before"}},
        {"type": "ai-title", "aiTitle": "Login bug"},
    )


def codex(home: Path, workspace: Path) -> None:
    lines(
        home / ".codex/sessions/2026/12/08/rollout-x.jsonl",
        {"type": "session_meta", "payload": {"id": "c1", "cwd": str(workspace)}},
        {
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": "<environment_context>…"}],
            },
        },
        {
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": "add a dark theme"}],
            },
        },
        {
            "type": "response_item",
            "payload": {
                "type": "function_call",
                "name": "shell",
                "call_id": "call_1",
                "arguments": json.dumps({"command": ["ls", "src"]}),
            },
        },
        {
            "type": "response_item",
            "payload": {"type": "function_call_output", "call_id": "call_1", "output": "app.ts"},
        },
        {
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "Done."}],
            },
        },
    )


def test_both_agents_sessions_are_found_with_their_folder_and_title(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    workspace.mkdir()
    claude(tmp_path, workspace)
    codex(tmp_path, workspace)
    found = {item.id: item for item in find(tmp_path)}
    assert set(found) == {"claude-code:abc", "codex:c1"}
    assert found["claude-code:abc"].title == "Login bug"
    assert found["codex:c1"].title == "add a dark theme"
    assert {item.workspace for item in found.values()} == {str(workspace)}

    bash = ToolRisk.EXEC
    assert conversation(found["claude-code:abc"], Redactor()) == [
        Exchange(
            "fix the login bug",
            (
                Call("toolu_1", "bash", {"command": "npm test"}, "npm test", bash),
                Result("toolu_1", True, "ok"),
                Turn("assistant", "Fixed: the token was stale."),
            ),
        )
    ]
    assert conversation(found["codex:c1"], Redactor()) == [
        Exchange(
            "add a dark theme",
            (
                Call("call_1", "bash", {"command": "ls src"}, "ls src", bash),
                Result("call_1", True, "app.ts"),
                Turn("assistant", "Done."),
            ),
        )
    ]


async def test_a_session_is_continued_as_a_plural_session(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    workspace.mkdir()
    codex(tmp_path, workspace)
    [item] = find(tmp_path)
    data = tmp_path / "data"
    await write_session(data, item, "r_imported", host_name="Dev", now=NOW, redactor=Redactor())

    info = read_session(session_path(data, "r_imported"))
    assert info is not None
    assert (info.title, info.workspace, info.prompts) == ("add a dark theme", str(workspace), 1)
    assert imported(data) == {"codex:c1": "r_imported"}


def test_plurals_own_runs_of_claude_code_are_not_offered(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    workspace.mkdir()
    lines(
        tmp_path / ".claude/projects/-work-app/run.jsonl",
        {
            "type": "user",
            "cwd": str(workspace),
            "message": {"content": "Continue this conversation. The available Plural tools and…"},
        },
    )
    assert find(tmp_path) == []


def test_a_session_in_a_throwaway_folder_is_not_offered(tmp_path: Path) -> None:
    assert {"/tmp/", "/private/tmp/"} <= set(THROWAWAY)
    lines(
        tmp_path / ".claude/projects/-throwaway/run.jsonl",
        {"type": "user", "cwd": "/throwaway", "message": {"content": "what is the codeword?"}},
    )
    assert find(tmp_path) == []


def test_a_session_in_the_home_folder_itself_is_not_offered(tmp_path: Path) -> None:
    lines(
        tmp_path / ".claude/projects/-home/chat.jsonl",
        {"type": "user", "cwd": str(tmp_path), "message": {"content": "free up disk space"}},
    )
    lines(
        tmp_path / ".claude/projects/-home-app/run.jsonl",
        {"type": "user", "cwd": str(tmp_path / "app"), "message": {"content": "fix the build"}},
    )
    assert [item.workspace for item in find(tmp_path)] == [str(tmp_path / "app")]


async def test_tool_calls_come_in_as_plurals_own_with_their_results(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    edit = {"file_path": "src/a.py", "old_string": "x = 1\n", "new_string": "x = 2\n"}
    lines(
        tmp_path / ".claude/projects/-work-app/e.jsonl",
        {"type": "user", "cwd": str(workspace), "message": {"content": "bump x"}},
        {
            "type": "assistant",
            "message": {
                "content": [{"type": "tool_use", "id": "t1", "name": "Edit", "input": edit}]
            },
        },
        {
            "type": "user",
            "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]},
        },
        {
            "type": "assistant",
            "message": {
                "content": [{"type": "tool_use", "id": "t2", "name": "TodoWrite", "input": NOTHING}]
            },
        },
    )
    [item] = find(tmp_path)
    data = tmp_path / "data"
    await write_session(data, item, "r_tools", host_name="Dev", now=NOW, redactor=Redactor())

    store = await SqliteEventStore.open(session_path(data, "r_tools"))
    try:
        events = [record.event for record in await store.read()]
    finally:
        await store.close()
    started = [event.call for event in events if isinstance(event, ToolStarted)]
    assert [(call.name, call.subject) for call in started] == [
        ("edit", "src/a.py"),
        ("TodoWrite", "{}"),
    ]
    ended = {event.call_id: event for event in events if isinstance(event, ToolEnded)}
    assert set(ended) == {"t1", "t2"}  # a call left without a result still ends
    diff = ended["t1"].diff
    assert diff is not None
    assert "+x = 2" in diff
    # The reply a call belongs to comes first, even when the agent said nothing.
    assert any(isinstance(event, MessageEnded) and event.text == "" for event in events)


def test_pi_sessions_are_found_too(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    lines(
        tmp_path / ".pi/agent/sessions/--app--/s.jsonl",
        {"type": "session", "id": "p1", "cwd": str(workspace)},
        {
            "type": "message",
            "message": {"role": "user", "content": [{"type": "text", "text": "hi"}]},
        },
        {
            "type": "message",
            "message": {
                "role": "assistant",
                "content": [
                    {"type": "text", "text": "Reading."},
                    {"type": "toolCall", "id": "c|1", "name": "read", "arguments": {"path": "a"}},
                ],
            },
        },
        {
            "type": "message",
            "message": {
                "role": "toolResult",
                "toolCallId": "c|1",
                "content": [{"type": "text", "text": "body"}],
                "isError": False,
            },
        },
    )
    [item] = find(tmp_path)
    assert (item.id, item.title, item.workspace) == ("pi:p1", "hi", str(workspace))
    [exchange] = conversation(item, Redactor())
    assert exchange.steps == (
        Turn("assistant", "Reading."),
        Call("c_1", "read", {"path": "a"}, "a", ToolRisk.READ),
        Result("c_1", True, "body"),
    )


def test_a_codex_session_resumed_into_a_second_file_is_listed_once(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    codex(tmp_path, workspace)
    first = tmp_path / ".codex/sessions/2026/12/08/rollout-x.jsonl"
    again = tmp_path / ".codex/sessions/2026/12/09/rollout-y.jsonl"
    again.parent.mkdir(parents=True)
    again.write_text(first.read_text())
    assert [item.path for item in find(tmp_path)] == [again]


def test_a_codex_exec_run_is_not_offered(tmp_path: Path) -> None:
    lines(
        tmp_path / ".codex/sessions/2026/12/08/rollout-e.jsonl",
        {
            "type": "session_meta",
            "payload": {"id": "e1", "cwd": str(tmp_path / "app"), "originator": "codex_exec"},
        },
        {
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": "go"}],
            },
        },
    )
    assert find(tmp_path) == []


def test_calls_that_only_wait_are_left_out(tmp_path: Path) -> None:
    workspace = tmp_path / "app"

    def call(call_id: str, name: str, arguments: dict[str, object]) -> dict[str, object]:
        return {
            "type": "message",
            "message": {
                "role": "assistant",
                "content": [
                    {"type": "toolCall", "id": call_id, "name": name, "arguments": arguments}
                ],
            },
        }

    def result(call_id: str) -> dict[str, object]:
        return {
            "type": "message",
            "message": {
                "role": "toolResult",
                "toolCallId": call_id,
                "content": [{"type": "text", "text": "out"}],
                "isError": False,
            },
        }

    lines(
        tmp_path / ".pi/agent/sessions/--app--/s.jsonl",
        {"type": "session", "id": "p1", "cwd": str(workspace)},
        {
            "type": "message",
            "message": {"role": "user", "content": [{"type": "text", "text": "hi"}]},
        },
        call("c1", "bash", {"command": "sleep 30"}),
        result("c1"),
        call("c2", "TaskStop", {}),
        result("c2"),
        call("c3", "bash", {"command": "npm test"}),
        result("c3"),
    )
    [item] = find(tmp_path)
    [exchange] = conversation(item, Redactor())
    assert exchange.steps == (
        Call("c3", "bash", {"command": "npm test"}, "npm test", ToolRisk.EXEC),
        Result("c3", True, "out"),
    )


def claude_tools(home: Path, workspace: Path) -> None:
    """A Claude Code session using the tools the first importer did not know."""

    def use(call_id: str, name: str, given: dict[str, object]) -> dict[str, object]:
        block = {"type": "tool_use", "id": call_id, "name": name, "input": given}
        return {"type": "assistant", "message": {"content": [block]}}

    lines(
        home / ".claude/projects/-work-app/tools.jsonl",
        {"type": "user", "cwd": str(workspace), "message": {"content": "tidy the module"}},
        use(
            "t1",
            "MultiEdit",
            {
                "file_path": "src/a.py",
                "edits": [
                    {"old_string": "x = 1\n", "new_string": "x = 2\n"},
                    {"old_string": "y = 1\n", "new_string": "y = 2\n"},
                ],
            },
        ),
        use("t2", "WebFetch", {"url": "https://example.com/docs", "prompt": "summarise"}),
        use("t3", "WebSearch", {"query": "python dataclass slots"}),
        use(
            "t4", "Task", {"description": "Find callers", "prompt": "…", "subagent_type": "Explore"}
        ),
        use("t5", "NotebookEdit", {"notebook_path": "n.ipynb", "new_source": "print(1)"}),
    )


def codex_code_mode(home: Path, workspace: Path) -> None:
    """A Codex session in code mode: its work goes through `exec` scripts and `apply_patch`."""

    def item(payload: dict[str, object]) -> dict[str, object]:
        return {"type": "response_item", "payload": payload}

    script = (
        "const r = await Promise.allSettled([\n"
        '  tools.exec_command({cmd:"rg -n \'login\' src",workdir:"/w"}),\n'
        "  tools.exec_command({cmd:'npm test',workdir:\"/w\"})\n"
        "]); text(JSON.stringify(r));\n"
    )
    patch = (
        "*** Begin Patch\n*** Update File: src/theme.js\n@@ export\n const a = 1;\n"
        "-const dark = false;\n+const dark = true;\n*** Add File: src/dark.css\n"
        "+body { background: black; }\n*** End Patch"
    )
    lines(
        home / ".codex/sessions/2026/12/09/rollout-code.jsonl",
        {"type": "session_meta", "payload": {"id": "c2", "cwd": str(workspace)}},
        item(
            {
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": "make it dark"}],
            }
        ),
        item({"type": "custom_tool_call", "name": "exec", "call_id": "e1", "input": script}),
        item({"type": "custom_tool_call_output", "call_id": "e1", "output": "ok"}),
        item(
            {
                "type": "custom_tool_call",
                "name": "exec",
                "call_id": "e2",
                "input": 'const r = await tools.web__run({search_query:[{q:"css dark mode"}]});',
            }
        ),
        item({"type": "custom_tool_call", "name": "apply_patch", "call_id": "p1", "input": patch}),
        item({"type": "custom_tool_call_output", "call_id": "p1", "output": "Success."}),
        item(
            {
                "type": "function_call",
                "name": "sleep",
                "call_id": "s1",
                "arguments": json.dumps({"seconds": 5}),
            }
        ),
    )


# The tools a reader's summary counts by kind; anything else reads as an "other call".
KNOWN = {"bash", "read", "edit", "write", "grep", "glob", "ls", "web_fetch", "web_search", "agent"}


def calls(item: imports.Foreign) -> list[Call]:
    return [
        step for ex in conversation(item, Redactor()) for step in ex.steps if isinstance(step, Call)
    ]


def test_other_agents_tools_come_in_by_what_they_did(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    claude_tools(tmp_path, workspace)
    codex_code_mode(tmp_path, workspace)
    found = {item.id: item for item in find(tmp_path)}

    claude_calls = calls(found["claude-code:tools"])
    assert [(call.name, call.subject) for call in claude_calls] == [
        ("edit", "src/a.py"),
        ("web_fetch", "https://example.com/docs"),
        ("web_search", "python dataclass slots"),
        ("agent", "Find callers"),
        ("edit", "n.ipynb"),
    ]
    assert claude_calls[3].args == {"task": "Find callers", "agent": "Explore"}

    codex_calls = calls(found["codex:c2"])
    assert [(call.name, call.subject) for call in codex_calls] == [
        ("bash", "rg -n 'login' src"),
        ("web_search", "css dark mode"),
        ("edit", "src/theme.js, src/dark.css"),
    ]  # and `sleep` only waited
    assert codex_calls[0].args == {"command": "rg -n 'login' src\nnpm test"}
    assert {call.name for call in [*claude_calls, *codex_calls]} <= KNOWN


async def test_a_patch_and_a_multi_edit_show_as_their_diff(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    claude_tools(tmp_path, workspace)
    codex_code_mode(tmp_path, workspace)
    data = tmp_path / "data"
    diffs: dict[str, str | None] = {}
    for item in find(tmp_path):
        room = f"r_{item.source.replace('-', '')}"
        await write_session(data, item, room, host_name="Dev", now=NOW, redactor=Redactor())
        store = await SqliteEventStore.open(session_path(data, room))
        try:
            for record in await store.read():
                if isinstance(record.event, ToolEnded):
                    diffs[record.event.call_id] = record.event.diff
        finally:
            await store.close()

    patch = diffs["p1"]
    assert patch is not None
    assert "--- a/src/theme.js\n+++ b/src/theme.js\n@@ -1,2 +1,2 @@\n" in patch
    assert "-const dark = false;\n+const dark = true;" in patch
    assert "--- /dev/null\n+++ b/src/dark.css\n@@ -0,0 +1,1 @@\n+body" in patch
    multi = diffs["t1"]
    assert multi is not None
    assert "+x = 2" in multi
    assert "+y = 2" in multi


async def test_two_picks_of_one_session_at_once_make_one_plural_session(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    workspace.mkdir()
    codex(tmp_path, workspace)
    state = tmp_path / "state"
    state.mkdir()
    rooms = SlowRooms()
    operations = Operations(state, cast("Rooms", rooms), cast("AgentSetup", NoAgent()))
    operations.home = tmp_path

    first, second = await asyncio.gather(
        operations.open_import("codex:c1", name="Dev"),
        operations.open_import("codex:c1", name="Dev"),
    )

    assert len(imported(state)) == 1
    assert rooms.started == 1
    assert first[0]["room"] == second[0]["room"]
    assert sorted([first[1], second[1]]) == [False, True]  # the second was handed the first's room


async def test_another_agents_session_is_continued_where_the_person_chose(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    workspace.mkdir()
    codex(tmp_path, workspace)
    state = tmp_path / "state"
    state.mkdir()
    rooms = SlowRooms()
    operations = Operations(state, cast("Rooms", rooms), cast("AgentSetup", NoAgent()))
    operations.home = tmp_path

    await operations.open_import(
        "codex:c1", name="Dev", channel="ch_1", audience=RoomVisibility.HIDDEN
    )

    assert rooms.asked[-1]["channel"] == "ch_1"
    assert rooms.asked[-1]["audience"] == "hidden"
    assert rooms.asked[-1]["organization"] is None


class SlowRooms:
    """Rooms that take a moment to start, as a real host does: long enough for a second click."""

    def __init__(self) -> None:
        self.rooms: list[dict[str, object]] = []
        self.started = 0
        self.asked: list[dict[str, object]] = []

    def listing(self) -> list[dict[str, object]]:
        return list(self.rooms)

    def running(self, room: str) -> None:
        return None

    async def start(self, folder: Path, title: str | None, **_: object) -> "Started":
        await asyncio.sleep(0.05)
        self.started += 1
        self.asked.append(_)
        room: dict[str, object] = {"room": str(_.get("resume")), "folder": folder.name}
        self.rooms.append(room)
        return Started(room)


@dataclass
class Started:
    room: dict[str, object]

    def public(self) -> dict[str, object]:
        return self.room


class NoAgent:
    """An agent setup with nothing chosen: what the rooms are given does not matter here."""

    class store:  # noqa: N801 - stands in for AgentSetup.store
        @staticmethod
        def relay() -> None:
            return None

        @staticmethod
        def keys() -> dict[str, str]:
            return {}

    def current(self) -> None:
        return None

    def config(self, choice: object) -> None:
        return None


# Scripts as Codex code mode really writes them (from local logs): the patch is a positional
# string or a constant, keys may be quoted, and one script may both edit and run.
PATCH = "*** Begin Patch\n*** Update File: src/a.py\n@@\n x = 1\n\n-y = 2\n+y = 3\n*** End Patch"
POSITIONAL = f"text(await tools.apply_patch({json.dumps(PATCH)}));\n"
VARIABLE = f"const patch = `{PATCH}`;\ntext(await tools.apply_patch(patch));\n"
MIXED = (
    f"const patch = {json.dumps(PATCH)};\nawait tools.apply_patch(patch);\n"
    'const r = await tools.exec_command({"cmd":"npm test","workdir":"/w"}); text(r.output);\n'
)
HEREDOC = (
    'await tools.exec_command({"cmd":' + json.dumps(f"apply_patch <<'EOF'\n{PATCH}\nEOF") + "});"
)
POLL = "const r=await tools.write_stdin({session_id:3,chars:''}); text(r);"
OPEN = 'const r=await tools.web__run({open:[{"ref_id":"https://example.com/a"}]}); text(r);'


def code_mode_calls(code: str) -> list[tuple[str, str]]:
    return [(call.name, call.subject) for call in imports._calls("e", "exec", {"input": code})]  # pyright: ignore[reportPrivateUsage]


def test_codex_code_mode_edits_come_in_as_edits_in_every_real_form() -> None:
    assert code_mode_calls(POSITIONAL) == [("edit", "src/a.py")]
    assert code_mode_calls(VARIABLE) == [("edit", "src/a.py")]
    assert code_mode_calls(HEREDOC) == [("edit", "src/a.py")]
    # A script that edits and runs keeps both; the result goes to the command.
    calls = imports._calls("e", "exec", {"input": MIXED})  # pyright: ignore[reportPrivateUsage]
    assert [(call.id, call.name, call.risk) for call in calls] == [
        ("e_edit", "edit", ToolRisk.WRITE),
        ("e", "bash", ToolRisk.EXEC),
    ]
    diff = calls[0].diff
    assert diff is not None
    # An empty context line a trimmed patch left bare stays a context line.
    assert "@@ -1,3 +1,3 @@\n x = 1\n \n-y = 2\n+y = 3" in diff
    assert code_mode_calls(OPEN) == [("web_fetch", "https://example.com/a")]
    assert code_mode_calls(POLL) == [("write_stdin", "")]  # only waits: left out as noise


def test_a_failed_codex_call_comes_in_failed(tmp_path: Path) -> None:
    def item(payload: dict[str, object]) -> dict[str, object]:
        return {"type": "response_item", "payload": payload}

    def output(call_id: str, text: str) -> dict[str, object]:
        content = [{"type": "input_text", "text": text}]
        return item({"type": "custom_tool_call_output", "call_id": call_id, "output": content})

    lines(
        tmp_path / ".codex/sessions/2026/12/09/rollout-f.jsonl",
        {"type": "session_meta", "payload": {"id": "f1", "cwd": str(tmp_path / "app")}},
        item(
            {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "go"}]}
        ),
        item({"type": "custom_tool_call", "name": "exec", "call_id": "a", "input": MIXED}),
        output("a", 'Script completed\nOutput:\n{"exit_code":1,"output":"1 failing"}'),
        item({"type": "custom_tool_call", "name": "exec", "call_id": "b", "input": POSITIONAL}),
        output("b", "Script failed\nScript error:\napply_patch verification failed"),
        item({"type": "custom_tool_call", "name": "exec", "call_id": "c", "input": MIXED}),
        output("c", 'Script completed\nOutput:\n{"exit_code":0,"output":"ok"}'),
        item(
            {
                "type": "function_call",
                "name": "shell",
                "call_id": "d",
                "arguments": json.dumps({"command": ["false"]}),
            }
        ),
        item(
            {
                "type": "function_call_output",
                "call_id": "d",
                "output": json.dumps({"output": "", "metadata": {"exit_code": 1}}),
            }
        ),
    )
    [item_] = find(tmp_path)
    [exchange] = conversation(item_, Redactor())
    results = {step.call_id: step.ok for step in exchange.steps if isinstance(step, Result)}
    assert results == {"a": False, "b": False, "c": True, "d": False}


def only_the_newest(monkeypatch: pytest.MonkeyPatch, count: int) -> None:
    # The listing of all folders takes each agent's newest (`LISTED`); a folder's own listing
    # offers older ones too.
    monkeypatch.setattr(imports, "LISTED", count)


def newer_codex(home: Path) -> None:
    path = home / ".codex/sessions/2026/12/10/rollout-n.jsonl"
    lines(
        path,
        {"type": "session_meta", "payload": {"id": "n1", "cwd": str(home / "other")}},
        {
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": "newer"}],
            },
        },
    )
    later = datetime(2027, 1, 1, tzinfo=UTC).timestamp()
    os.utime(path, (later, later))


def test_an_older_session_of_a_folder_opens_however_many_are_newer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    only_the_newest(monkeypatch, 1)
    workspace = tmp_path / "app"
    codex(tmp_path, workspace)
    newer_codex(tmp_path)
    assert [item.id for item in find(tmp_path)] == ["codex:n1"]
    found = imports.find_one(tmp_path, "codex:c1")
    assert found is not None
    assert found.workspace == str(workspace)
    assert imports.find_one(tmp_path, "codex:../../etc") is None
    claude(tmp_path, workspace)
    assert imports.find_one(tmp_path, "claude-code:abc") is not None


async def test_an_older_session_is_continued_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    only_the_newest(monkeypatch, 1)
    workspace = tmp_path / "app"
    workspace.mkdir()
    codex(tmp_path, workspace)
    newer_codex(tmp_path)
    state = tmp_path / "state"
    state.mkdir()
    operations = Operations(state, cast("Rooms", SlowRooms()), cast("AgentSetup", NoAgent()))
    operations.home = tmp_path
    room, started = await operations.open_import("codex:c1", name="Dev")
    assert started
    assert imported(state) == {"codex:c1": room["room"]}
    assert not operations._importing  # pyright: ignore[reportPrivateUsage]


def codex_said(role: str, text: str, at: str = "") -> dict[str, object]:
    content = [{"type": "input_text", "text": text}]
    payload = {"type": "message", "role": role, "content": content}
    return {"type": "response_item", "timestamp": at, "payload": payload}


@pytest.mark.parametrize(
    "meta",
    [
        {"source": {"subagent": {"other": "guardian"}}},
        {"source": {"subagent": "review"}},
        {"source": {"subagent": {"thread_spawn": {"depth": 1}}}},
        {"source": "vscode", "thread_source": "subagent"},
    ],
)
def test_what_codex_runs_for_itself_is_not_offered(tmp_path: Path, meta: dict[str, object]) -> None:
    head = {"id": "g1", "cwd": str(tmp_path / "app"), **meta}
    lines(
        tmp_path / ".codex/sessions/2026/12/08/rollout-g.jsonl",
        {"type": "session_meta", "payload": head},
        codex_said("user", "The following is the Codex agent history whose request action…"),
    )
    assert find(tmp_path) == []
    assert imports.find_one(tmp_path, "codex:g1") is None


def test_a_codex_fork_keeps_its_own_id_and_codexs_name_for_it(tmp_path: Path) -> None:
    folder = str(tmp_path / "app")
    lines(
        tmp_path / ".codex/sessions/2026/12/08/rollout-f.jsonl",
        {"type": "session_meta", "payload": {"id": "child", "cwd": folder}},
        {"type": "session_meta", "payload": {"id": "parent", "cwd": folder}},
        codex_said("user", "go"),
    )
    lines(
        tmp_path / ".codex/session_index.jsonl",
        {"id": "child", "thread_name": "Old name"},
        {"id": "child", "thread_name": "Dark theme"},
    )
    assert [(item.id, item.title) for item in find(tmp_path)] == [("codex:child", "Dark theme")]


def test_sessions_passed_over_do_not_push_the_persons_own_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    only_the_newest(monkeypatch, 1)
    claude(tmp_path, tmp_path / "app")
    run = tmp_path / ".claude/projects/-work-app/run.jsonl"
    said = {"content": "Continue. The available Plural tools and then each message follow."}
    lines(run, {"type": "user", "cwd": str(tmp_path / "app"), "message": said})
    later = datetime(2027, 1, 1, tzinfo=UTC).timestamp()
    os.utime(run, (later, later))
    assert [item.id for item in find(tmp_path)] == ["claude-code:abc"]


@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("<ide_opened_file>a.ts</ide_opened_file>\nfix it", "fix it"),
        ('<in-app-browser-context source="x">p</in-app-browser-context>\n## My request:\nhi', "hi"),
        ("# Files mentioned by the user:\n\n## a.md: /a.md\n\n## My request for Codex:\nhi", "hi"),
        ('<pasted_content id="1">the log</pasted_content>', "the log"),
        ("why?\n## My request:\nkeep all of it", "why?\n## My request:\nkeep all of it"),
        ("<command-name>/model</command-name>\n<command-args></command-args>", None),
        ("[Request interrupted by user for tool use]", None),
        ("</image>", None),
        ("<environment_context>cut", None),
    ],
)
def test_only_what_the_person_wrote_is_theirs(text: str, said: str | None) -> None:
    assert imports._said(text) == said  # pyright: ignore[reportPrivateUsage]


def test_a_prompt_sent_while_claude_worked_is_kept(tmp_path: Path) -> None:
    def queued(prompt: str, kind: str, mode: str = "prompt") -> dict[str, object]:
        origin = {"kind": kind}
        body = {"type": "queued_command", "prompt": prompt, "commandMode": mode, "origin": origin}
        return {"type": "attachment", "attachment": body}

    def answer(text: str) -> dict[str, object]:
        return {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}

    lines(
        tmp_path / ".claude/projects/-work-app/q.jsonl",
        {"type": "user", "cwd": str(tmp_path / "app"), "message": {"content": "fix it"}},
        answer("Looking."),
        queued("and do not commit", "human"),
        queued("a report", "peer"),
        queued("done", "task-notification", "task-notification"),
        answer("Will not."),
    )
    [item] = find(tmp_path)
    assert [(found.prompt, found.reply) for found in conversation(item, Redactor())] == [
        ("fix it", "Looking."),
        ("and do not commit", "Will not."),
    ]


async def test_a_fork_is_not_taken_for_the_continued_session(tmp_path: Path) -> None:
    claude(tmp_path, tmp_path / "app")
    [item] = find(tmp_path)
    await write_session(tmp_path, item, "r_first", host_name="Dev", now=NOW, redactor=Redactor())
    fork_session(tmp_path, "r_first", "r_fork", now=NOW)
    assert imported(tmp_path) == {"claude-code:abc": "r_first"}


# One that its form gives away, and one only the agent setup knows.
KNOWN_FORM = "ghp_" + "a1B2" * 9
SAVED = "Zq7-plain-looking-saved-value-41"


def with_keys(home: Path) -> imports.Foreign:
    (home / "app").mkdir()
    lines(
        home / ".claude/projects/-app/keys.jsonl",
        {
            "type": "user",
            "cwd": str(home / "app"),
            "message": {"content": f"{'deploy it with the token ' * 2} {SAVED} {KNOWN_FORM}"},
        },
        {
            "type": "assistant",
            "message": {
                "content": [
                    {
                        "type": "tool_use",
                        "id": "t1",
                        "name": "Bash",
                        "input": {"command": f"deploy --token {SAVED}"},
                    },
                    {"type": "text", "text": f"Used {KNOWN_FORM}."},
                ]
            },
        },
        {
            "type": "user",
            "message": {
                "content": [
                    {
                        "type": "tool_result",
                        "tool_use_id": "t1",
                        # Half of the key is past what is kept of an output.
                        "content": "x" * (imports.OUTPUT_CHARS - 20) + SAVED,
                    }
                ]
            },
        },
    )
    [item] = find(home)
    return imports.find_one(home, item.id) or item


def kept(data: Path, room: str) -> bytes:
    path = session_path(data, room)
    return b"".join(file.read_bytes() for file in path.parent.glob(f"{path.name}*"))


async def test_the_keys_in_a_continued_session_are_masked(tmp_path: Path) -> None:
    item = with_keys(tmp_path)
    await write_session(
        tmp_path, item, "r_keys", host_name="Dev", now=NOW, redactor=Redactor([SAVED])
    )
    stored = kept(tmp_path, "r_keys")
    assert b"deploy --token [REDACTED]" in stored
    assert b"Used [REDACTED]." in stored
    assert SAVED[:12].encode() not in stored
    assert KNOWN_FORM[:12].encode() not in stored


async def test_a_session_an_older_version_continued_is_masked_when_it_opens(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    item = with_keys(tmp_path)

    class Nothing(Redactor):
        def redact(self, text: str) -> str:
            return text

    path = await write_session(
        tmp_path / "state", item, "r_older", host_name="Dev", now=NOW, redactor=Nothing()
    )
    db = sqlite3.connect(path)
    db.execute("DELETE FROM meta WHERE key = ?", (imports.IMPORTED_MASKED,))
    db.commit()
    before = db.execute("SELECT seq, id, ts, type FROM events ORDER BY seq").fetchall()
    db.close()
    assert SAVED.encode() in kept(tmp_path / "state", "r_older")
    (tmp_path / "state/credentials.json").write_text(json.dumps({"keys": {"other": SAVED}}))

    named = read_session(path)
    assert named is not None
    settings = HostSettings(
        data_dir=tmp_path / "state",
        workspace=tmp_path / "app",
        room="r_older",
        provider="fake",
        mcp_url=None,
        title=named.title,
    )
    host = await build_host(settings, provider=FakeProvider([]))
    try:
        assert await host.store.meta(imports.IMPORTED_MASKED)
        stored = kept(tmp_path / "state", "r_older")
        assert b"deploy --token [REDACTED]" in stored
        assert SAVED.encode() not in stored
        assert KNOWN_FORM[:12].encode() not in stored
        title = await host.store.meta("title")
        assert title is not None
        assert SAVED[:8] not in title
        assert not await mask_imported(host.store, Redactor())
    finally:
        await host.store.close()
    db = sqlite3.connect(path)
    after = db.execute("SELECT seq, id, ts, type FROM events ORDER BY seq").fetchall()
    db.close()
    assert after[: len(before)] == before


HALF = "\ud83d"  # json.dumps writes it as an escape, as JavaScript does


async def test_half_an_emoji_does_not_keep_a_session_from_being_continued(tmp_path: Path) -> None:
    lines(
        tmp_path / ".codex/sessions/2026/12/08/rollout-x.jsonl",
        {"type": "session_meta", "payload": {"id": "c1", "cwd": str(tmp_path / "app")}},
        {
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": f"say hi {HALF}"}],
            },
        },
        {
            "type": "response_item",
            "payload": {
                "type": "function_call",
                "name": "shell",
                "call_id": "call_1",
                "arguments": json.dumps({"command": ["echo", HALF]}),
            },
        },
        {
            "type": "response_item",
            "payload": {
                "type": "function_call_output",
                "call_id": "call_1",
                "output": json.dumps({"output": f"hi {HALF}", "metadata": {"exit_code": 0}}),
            },
        },
    )
    [item] = find(tmp_path)
    assert item.title == "say hi ?"
    [exchange] = conversation(item, Redactor())
    call, result = exchange.steps
    assert isinstance(call, Call)
    assert isinstance(result, Result)
    assert (call.subject, result.output) == ("echo ?", "hi ?")
    await write_session(tmp_path, item, "r_half", host_name="Dev", now=NOW, redactor=Redactor())


@pytest.mark.skipif(not hasattr(os, "geteuid") or os.geteuid() == 0, reason="root reads any file")
def test_one_bad_file_does_not_hide_the_other_sessions(tmp_path: Path) -> None:
    claude(tmp_path, tmp_path / "app")
    codex(tmp_path, tmp_path / "app")
    for bad in (
        tmp_path / ".claude/projects/-work-app/locked.jsonl",
        tmp_path / ".codex/sessions/2026/12/08/rollout-locked.jsonl",
    ):
        bad.write_text("{}")
        bad.chmod(0)
    deep = "[" * 200_000 + "]" * 200_000
    with (tmp_path / ".claude/projects/-work-app/abc.jsonl").open("a") as file:
        file.write(f'{{"type": "user", "message": {{"content": {deep}}}}}\n')
        file.write(f'{{"type": "user", "message": {{"content": {"[" * 2_000 + "]" * 2_000}}}}}\n')
    for folder in (None, tmp_path / "app"):
        assert {item.id for item in find(tmp_path, folder)} >= {"codex:c1"}
    item = imports.find_one(tmp_path, "claude-code:abc")
    assert item is not None
    assert conversation(item, Redactor())


def prompt(text: str, workspace: Path) -> dict[str, object]:
    return {"type": "user", "cwd": str(workspace), "message": {"content": text}}


def test_unchanged_files_are_not_read_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    claude(tmp_path, tmp_path / "app")
    codex(tmp_path, tmp_path / "app")
    before = find(tmp_path)
    assert len(before) == 2

    def unread(path: Path) -> None:
        raise AssertionError(f"read again: {path}")

    monkeypatch.setattr(imports, "_claude_head", unread)
    monkeypatch.setattr(imports, "_codex_head", unread)
    assert find(tmp_path) == before


def test_only_what_was_added_to_a_claude_file_is_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    claude(tmp_path, tmp_path / "app")
    path = tmp_path / ".claude/projects/-work-app/abc.jsonl"
    assert [item.title for item in find(tmp_path)] == ["Login bug"]
    parsed: list[str] = []
    whole = imports._parsed  # pyright: ignore[reportPrivateUsage]

    def counted(text: str) -> object:
        parsed.append(text)
        return whole(text)

    monkeypatch.setattr(imports, "_parsed", counted)
    added = json.dumps({"type": "custom-title", "customTitle": "Stale token"}) + "\n"
    with path.open("a") as file:
        file.write(added)
    [item] = find(tmp_path)
    assert item.title == "Stale token"
    assert item.workspace == str(tmp_path / "app")
    assert parsed == [added]


def test_a_line_still_being_written_is_read_when_it_is_whole(tmp_path: Path) -> None:
    claude(tmp_path, tmp_path / "app")
    path = tmp_path / ".claude/projects/-work-app/abc.jsonl"
    title = json.dumps({"type": "custom-title", "customTitle": "Stale token"})
    with path.open("a") as file:
        file.write(title[:20])
    assert [item.title for item in find(tmp_path)] == ["Login bug"]
    with path.open("a") as file:
        file.write(title[20:])
    assert [item.title for item in find(tmp_path)] == ["Stale token"]
    with path.open("a") as file:
        file.write("\n" + json.dumps({"type": "custom-title", "customTitle": "Token"}) + "\n")
    assert [item.title for item in find(tmp_path)] == ["Token"]


def test_a_claude_file_written_anew_is_read_from_its_start(tmp_path: Path) -> None:
    claude(tmp_path, tmp_path / "app")
    path = tmp_path / ".claude/projects/-work-app/abc.jsonl"
    assert [item.title for item in find(tmp_path)] == ["Login bug"]
    size = path.stat().st_size
    lines(path, prompt("add a dark theme " + "x" * size, tmp_path / "other"))
    [item] = find(tmp_path)
    assert item.title.startswith("add a dark theme")
    assert item.workspace == str(tmp_path / "other")
    lines(path, prompt("short", tmp_path / "app"))
    assert [item.title for item in find(tmp_path)] == ["short"]


def test_plurals_own_run_stays_out_when_it_grows(tmp_path: Path) -> None:
    path = tmp_path / ".claude/projects/-work-app/own.jsonl"
    own = prompt("You are the model behind Plural", tmp_path / "app")
    lines(path, own)
    assert find(tmp_path) == []
    lines(path, own, prompt("fix the login bug", tmp_path / "app"))
    assert find(tmp_path) == []


def test_a_deleted_file_is_forgotten(tmp_path: Path) -> None:
    claude(tmp_path, tmp_path / "app")
    path = tmp_path / ".claude/projects/-work-app/abc.jsonl"
    assert len(find(tmp_path)) == 1
    path.unlink()
    assert find(tmp_path) == []
    assert path not in imports._HEADS  # pyright: ignore[reportPrivateUsage]
    assert path not in imports._CLAUDE_READ  # pyright: ignore[reportPrivateUsage]
