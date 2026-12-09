"""Other agents' sessions (Claude Code, Codex) are found and continued as Plural sessions."""

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest

from plural.storage import imports
from plural.storage.imports import conversation, find, imported, write_session
from plural.storage.sessions import read_session, session_path

NOW = datetime(2026, 12, 8, tzinfo=UTC)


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
                    {"type": "tool_use", "name": "Bash", "input": {"command": "npm test"}},
                ]
            },
        },
        {"type": "user", "message": {"content": [{"type": "tool_result", "content": "ok"}]}},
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
                "arguments": json.dumps({"command": ["ls", "src"]}),
            },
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

    assert conversation(found["claude-code:abc"]) == [
        ("fix the login bug", "· Bash: npm test\n\nFixed: the token was stale.")
    ]
    assert conversation(found["codex:c1"]) == [("add a dark theme", "· shell: ls src\n\nDone.")]


async def test_a_session_is_continued_as_a_plural_session(tmp_path: Path) -> None:
    workspace = tmp_path / "app"
    workspace.mkdir()
    codex(tmp_path, workspace)
    [item] = find(tmp_path)
    data = tmp_path / "data"
    await write_session(data, item, "r_imported", host_name="Dev", now=NOW)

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
