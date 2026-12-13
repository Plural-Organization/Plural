"""What the agent's tools may reach: protected names in any case, files it may read but not
change, writes outside the workspace, and the home folder's credential stores."""

from pathlib import Path, PurePath

import pytest
from tests.doubles import FakeProvider, reply, use_tool
from tests.loop_support import StubGate, collect, make_loop, turn

from plural.agent.loop.events import AgentEvent, ToolEnd
from plural.agent.sandbox.base import PathDenied, Workspace
from plural.core.policy.engine import Policy, ToolInvocation, evaluate
from plural.core.policy.rules import RuleSet
from plural.core.provenance import direct, from_proposal
from plural.protocol.models import PermissionMode, PolicyAction, Role, ToolRisk
from plural.security.secrets import is_denied_path
from plural.storage.workspace_files import NotShown, read_in

HOST = direct("p_host", Role.HOST)
GUEST = from_proposal("p_alia", Role.PARTICIPANT)


def _end(events: list[AgentEvent]) -> ToolEnd:
    return next(event for event in events if isinstance(event, ToolEnd))


def _action(name: str, risk: ToolRisk, subject: str, *, guest: bool = False) -> PolicyAction:
    invocation = ToolInvocation(name=name, risk=risk, subject=subject)
    return evaluate(Policy(), invocation, GUEST if guest else HOST).action


@pytest.mark.parametrize(
    "path", [".ENV", "app/.Env.Local", ".git/CONFIG", "sub/.GIT/config", "x/.SSH/id", "A.PEM"]
)
def test_protected_names_are_matched_without_case(path: str) -> None:
    assert is_denied_path(PurePath(path))


def test_the_read_rule_for_env_files_ignores_case() -> None:
    assert _action("read", ToolRisk.READ, "config/.ENV") is PolicyAction.DENY
    assert _action("read", ToolRisk.READ, "config/app.py") is PolicyAction.ALLOW


@pytest.mark.parametrize(
    "path",
    [
        ".git/hooks/pre-commit",
        ".git/config",
        "sub/.git",
        "g/.GIT/config",
        ".mcp.json",
        ".envrc",
        ".vscode/tasks.json",
        ".github/workflows/ci.yml",
        ".GitHub/Workflows/ci.yml",
        ".husky/pre-commit",
        ".githooks/pre-push",
        ".claude/settings.json",
        ".cursor/mcp.json",
        ".devcontainer/devcontainer.json",
        ".gitlab-ci.yml",
        ".circleci/config.yml",
    ],
)
def test_files_that_run_things_are_not_written_unapproved(tmp_path: Path, path: str) -> None:
    workspace = Workspace.at(tmp_path)
    with pytest.raises(PathDenied):
        workspace.resolve(path, write=True)


def test_git_internals_stay_readable(tmp_path: Path) -> None:
    (tmp_path / ".git").mkdir()
    (tmp_path / ".git" / "HEAD").write_text("ref: refs/heads/main\n")
    workspace = Workspace.at(tmp_path)
    assert workspace.resolve(".git/HEAD") == tmp_path.resolve() / ".git" / "HEAD"
    assert not workspace.is_denied(tmp_path / ".git" / "HEAD")
    assert workspace.resolve(".github/workflows/ci.yml").name == "ci.yml"


async def test_the_hosts_own_write_outside_the_workspace_asks(tmp_path: Path) -> None:
    root, elsewhere = tmp_path / "work", tmp_path / "elsewhere"
    root.mkdir()
    elsewhere.mkdir()
    target = elsewhere / "new.txt"
    gate = StubGate()
    provider = FakeProvider([use_tool("write", path=str(target), content="x"), reply("done")])
    events = await collect(make_loop(root, provider, gate), turn("write it"))
    assert [(folder, write) for folder, write, _ in gate.folders] == [
        (str(elsewhere.resolve()), True)
    ]
    assert _end(events).result.is_error
    assert not target.exists()


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    home = (tmp_path / "home").resolve()
    (home / ".config" / "gh").mkdir(parents=True)
    (home / ".config" / "gh" / "hosts.yml").write_text("oauth_token: gho_x\n")
    (home / ".zsh_history").write_text("export TOKEN=x\n")
    (home / ".cargo").mkdir()
    (home / ".cargo" / "credentials.toml").write_text("token = 'x'\n")
    (home / "notes.txt").write_text("notes\n")
    monkeypatch.setenv("HOME", str(home))
    return home


def test_a_folder_opened_above_a_credential_store_does_not_open_it(
    tmp_path: Path, home: Path
) -> None:
    root = tmp_path / "work"
    root.mkdir()
    opened = Workspace.at(root).granting(home, write=False)
    assert opened.resolve(str(home / "notes.txt")).name == "notes.txt"
    for secret in (
        home / ".config" / "gh" / "hosts.yml",
        home / ".zsh_history",
        home / ".cargo" / "credentials.toml",
    ):
        with pytest.raises(PathDenied):
            opened.resolve(str(secret))
        assert opened.is_denied(secret)


async def test_the_host_run_does_not_read_a_credential_store(tmp_path: Path, home: Path) -> None:
    root = tmp_path / "work"
    root.mkdir()
    gate = StubGate()
    path = str(home / ".config" / "gh" / "hosts.yml")
    provider = FakeProvider([use_tool("read", path=path), reply("done")])
    events = await collect(make_loop(root, provider, gate), turn("read it"))
    result = _end(events).result
    assert result.is_error
    assert "protected" in result.content
    assert "gho_x" not in result.content


@pytest.mark.parametrize(
    "command",
    [
        "git diff --no-index a b",
        "git diff /etc/hosts a",
        "git diff -- a ~/.zsh_history",
        "git diff a ../../secret",
        'git diff "/etc/hosts" a',
    ],
)
def test_git_diff_of_files_outside_the_repository_asks(command: str) -> None:
    assert _action("bash", ToolRisk.EXEC, command) is PolicyAction.ASK


@pytest.mark.parametrize("command", ["git diff", "git diff HEAD~1 src/a.py", "git diff main..HEAD"])
def test_git_diff_inside_the_repository_still_goes_unasked(command: str) -> None:
    assert _action("bash", ToolRisk.EXEC, command) is PolicyAction.ALLOW


@pytest.mark.parametrize("asked", [".ENV", "sub/.env", ".env", "id_rsa"])
def test_the_app_is_not_shown_a_protected_file(tmp_path: Path, asked: str) -> None:
    (tmp_path / ".ENV").write_text("SECRET=1\n")
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / ".env").write_text("SECRET=2\n")
    (tmp_path / "keys").mkdir()
    (tmp_path / "keys" / "id_rsa").write_text("KEY\n")
    with pytest.raises(NotShown) as refused:
        read_in(tmp_path, asked)
    assert refused.value.code in {"protected", "no_file"}
    assert "SECRET" not in str(refused.value)


@pytest.mark.parametrize("mode", [PermissionMode.AUTO, PermissionMode.DANGER])
def test_a_protected_file_asks_the_host_in_every_mode(mode: PermissionMode) -> None:
    invocation = ToolInvocation(
        name="write", risk=ToolRisk.WRITE, subject=".github/workflows/ci.yml", protected=True
    )
    assert evaluate(Policy(mode=mode), invocation, HOST).action is PolicyAction.ASK
    assert evaluate(Policy(mode=mode), invocation, GUEST).action is PolicyAction.DENY
    trusted = Policy(mode=mode, trusted=frozenset({"p_alia"}))
    assert evaluate(trusted, invocation, GUEST).action is PolicyAction.DENY
    block = RuleSet.from_mapping({"write": {".github/*": "deny"}})
    blocked = Policy(mode=mode).with_session(block)
    assert evaluate(blocked, invocation, HOST).action is PolicyAction.DENY


async def test_the_host_approves_a_change_to_a_protected_file(tmp_path: Path) -> None:
    target = tmp_path / ".github" / "workflows" / "ci.yml"
    gate = StubGate()
    provider = FakeProvider(
        [use_tool("write", path=".github/workflows/ci.yml", content="on: push\n"), reply("ok")]
    )
    await collect(make_loop(tmp_path, provider, gate), turn("add ci"))
    assert [call.protected for call in gate.calls] == [True]
    assert target.read_text() == "on: push\n"

    refused = StubGate(allowed=False)
    provider = FakeProvider(
        [use_tool("write", path=".github/workflows/ci.yml", content="x"), reply("ok")]
    )
    await collect(make_loop(tmp_path, provider, refused), turn("change ci"))
    assert target.read_text() == "on: push\n"


async def test_an_ordinary_write_is_not_marked_protected(tmp_path: Path) -> None:
    gate = StubGate()
    provider = FakeProvider([use_tool("write", path="src/a.py", content="x"), reply("ok")])
    await collect(make_loop(tmp_path, provider, gate), turn("write"))
    assert [call.protected for call in gate.calls] == [False]
