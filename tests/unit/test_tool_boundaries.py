"""What the agent's tools may reach: protected names in any case, files it may read but not
change, writes outside the workspace, and the home folder's credential stores."""

import sys
from pathlib import Path, PurePath, PureWindowsPath

import pytest
from tests.doubles import FakeProvider, reply, use_tool
from tests.loop_support import StubGate, collect, make_loop, turn

from plural.agent.loop.events import AgentEvent, ToolEnd
from plural.agent.sandbox.base import PathDenied, PathOutsideWorkspace, Workspace
from plural.core.policy.engine import Policy, ToolInvocation, evaluate
from plural.core.policy.rules import RuleSet
from plural.core.provenance import direct, from_proposal
from plural.protocol.models import PermissionMode, PolicyAction, Role, ToolRisk
from plural.security.paths import real_path
from plural.security.secrets import (
    is_credential_store,
    is_denied_path,
    is_write_protected,
    local_disk,
)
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
    # Where Windows looks for the home folder.
    monkeypatch.setenv("USERPROFILE", str(home))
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


def other_names(folder: Path) -> list[str]:
    """More names macOS opens the folder under."""
    disk = folder.stat()
    return [
        str(folder).swapcase(),
        f"/System/Volumes/Data{folder}",
        f"/.vol/{disk.st_dev}/{disk.st_ino}",
    ]


@pytest.mark.skipif(sys.platform != "darwin", reason="these names are macOS's")
def test_a_folder_is_judged_by_its_own_name_whatever_it_is_called(
    tmp_path: Path, home: Path
) -> None:
    root = tmp_path / "work"
    (root / "src").mkdir(parents=True)
    workspace = Workspace.at(root)
    for name in other_names(home):
        assert real_path(Path(name)) == real_path(home), name
        opened = workspace.granting(real_path(Path(name)), write=True)
        assert opened.resolve(f"{name}/notes.txt").name == "notes.txt"
        for secret in (".zsh_history", ".config/gh/hosts.yml", ".codex/auth.json"):
            with pytest.raises(PathDenied):
                opened.resolve(f"{name}/{secret}")
    # The project is the project, and what is outside it stays outside.
    assert Workspace.at(Path(str(root).swapcase())) == workspace
    for name in other_names(root):
        assert workspace.outside(f"{name}/src/new/a.py") is None
        assert workspace.resolve(f"{name}/src/a.py") == workspace.root / "src" / "a.py"
        with pytest.raises(PathDenied):
            workspace.resolve(f"{name}/.vscode/tasks.json", write=True)
        with pytest.raises(PathOutsideWorkspace):
            workspace.resolve(f"{name}/../home/notes.txt")


def test_what_is_closed_stays_closed_in_a_folder_opened_inside_it(tmp_path: Path) -> None:
    root, other = tmp_path / "work", tmp_path / "other"
    for folder in (root, other / ".git" / "hooks", other / ".vscode", other / ".github/workflows"):
        folder.mkdir(parents=True)
    (other / ".git" / "config").write_text("[remote]\n\turl = https://me:token@example.com\n")
    (other / ".git" / "HEAD").write_text("ref: refs/heads/main\n")
    workspace = Workspace.at(root)

    def opened(path: Path) -> Workspace:
        folder = workspace.outside(str(path))
        assert folder is not None
        return workspace.granting(folder, write=True)

    config = other / ".git" / "config"
    with pytest.raises(PathDenied):
        opened(config).resolve(str(config))
    assert opened(config).is_denied(config)
    head = other / ".git" / "HEAD"
    assert opened(head).resolve(str(head)) == real_path(head)
    for runs in (
        other / ".git" / "hooks" / "pre-commit",
        other / ".vscode" / "tasks.json",
        other / ".github" / "workflows" / "ci.yml",
    ):
        with pytest.raises(PathDenied):
            opened(runs).resolve(str(runs), write=True)
        # The host is asked about the change itself, and a yes lets it through.
        assert opened(runs).write_protected(str(runs)) == real_path(runs)
        allowed = opened(runs).unlocking(real_path(runs))
        assert allowed.resolve(str(runs), write=True) == real_path(runs)


def test_a_project_in_a_closed_folder_is_open(tmp_path: Path) -> None:
    root = tmp_path / ".plural" / "worktrees" / "app-1"
    (root / ".git").mkdir(parents=True)
    workspace = Workspace.at(root)
    assert workspace.resolve("src/a.py", write=True) == real_path(root) / "src" / "a.py"
    for name in (".git/config", ".plural/x", ".ssh/id"):
        with pytest.raises(PathDenied):
            workspace.resolve(name)


def test_the_rest_of_a_worktree_is_no_more_closed_than_the_persons_own_folder(
    tmp_path: Path,
) -> None:
    worktrees = tmp_path / ".plural" / "worktrees"
    for folder in ("mono-1/web", "mono-1/ui", "mono-1/.ssh", "mono-2/ui"):
        (worktrees / folder).mkdir(parents=True)
    # What git leaves in a worktree.
    (worktrees / "mono-1" / ".git").write_text("gitdir: elsewhere\n")
    workspace = Workspace.at(worktrees / "mono-1" / "web")

    beside = workspace.outside("../ui/button.ts")
    assert beside is not None
    assert beside == real_path(worktrees) / "mono-1" / "ui"
    assert not workspace.closed(beside)
    opened = workspace.granting(beside, write=False)
    assert opened.resolve("../ui/button.ts") == beside / "button.ts"
    for name in ("../.ssh", "../../mono-2/ui", "../../../sessions"):
        assert workspace.closed(real_path(workspace.root / name)), name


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
        "git diff C:/Users/me/.kube/config a",
        r"git diff C:\Users\me\.kube\config a",
        'git diff "D:/keys/id" a',
        r"git diff a ..\..\secret",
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


@pytest.mark.parametrize(
    "path",
    [
        r"C:\work\.env.",
        r"C:\work\.env ",
        r"C:\work\.ENV. .",
        r"C:\work\.ssh.\id",
        r"C:\work\.env::$DATA",
        r"C:\work\.ssh::$INDEX_ALLOCATION\id",
        r"C:\work\notes.txt:hidden",
        r"C:\work\key.pem.",
    ],
)
def test_a_name_windows_opens_as_a_protected_one_is_protected(path: str) -> None:
    assert is_denied_path(PureWindowsPath(path))


@pytest.mark.parametrize(
    "path", [r"C:\work\src\app.py", r"C:\work\.env.example", r"D:\notes\today.txt"]
)
def test_an_ordinary_windows_path_is_not_protected(path: str) -> None:
    assert not is_denied_path(PureWindowsPath(path))


@pytest.mark.parametrize(
    "path",
    [
        r"C:\work\.mcp.json.",
        r"C:\work\.envrc ",
        r"C:\work\.vscode.\tasks.json",
        r"C:\work\.github.\workflows \ci.yml",
        r"C:\work\.GIT.\hooks\pre-commit",
    ],
)
def test_a_file_that_runs_things_is_write_protected_under_its_windows_names(path: str) -> None:
    assert is_write_protected(PureWindowsPath(path))


def test_a_disk_named_through_this_computers_own_share_is_the_disk() -> None:
    home = PureWindowsPath(r"C:\Users\me\.kube\config")

    for written in (
        r"\\localhost\C$\Users\me\.kube\config",
        r"\\127.0.0.1\c$\Users\me\.kube\config",
        r"\\MYPC\C$\Users\me\.kube\config",
    ):
        assert local_disk(PureWindowsPath(written), computer="mypc") == home
    # Another computer's disk, or a share that is not a whole disk, is left as it is.
    elsewhere = PureWindowsPath(r"\\fileserver\C$\Users\me")
    assert local_disk(elsewhere, computer="mypc") == elsewhere
    shared = PureWindowsPath(r"\\localhost\projects\app")
    assert local_disk(shared, computer="mypc") == shared


def test_the_sign_ins_of_the_agents_are_credential_stores_wherever_they_are_kept(
    tmp_path: Path, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for store in (".codex/auth.json", ".gemini/oauth_creds.json", ".config/github-copilot/a"):
        assert is_credential_store(home / store), store
    assert not is_credential_store(home / ".codex" / "config.toml")

    moved = tmp_path / "elsewhere"
    assert not is_credential_store(moved / "auth.json")
    monkeypatch.setenv("CODEX_HOME", str(moved))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))

    assert is_credential_store(moved / "auth.json")
    assert is_credential_store(tmp_path / "data" / "opencode" / "auth.json")
    assert not is_credential_store(moved / "config.toml")
    assert not is_credential_store(tmp_path / "data" / "notes.txt")


def test_the_windows_stores_of_keys_and_browsers_are_credential_stores(
    tmp_path: Path, home: Path
) -> None:
    for store in (
        "AppData/Roaming/GitHub CLI/hosts.yml",
        "AppData/Local/Google/Chrome/User Data/Default/Login Data",
        "AppData/Local/Microsoft/Edge/User Data/Default/Cookies",
        "AppData/Roaming/Microsoft/Credentials/ABCD",
        "AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine/ConsoleHost_history.txt",
        "AppData/Roaming/Mozilla/Firefox/Profiles/x/logins.json",
        "_netrc",
    ):
        assert is_credential_store(home / store), store
    assert not is_credential_store(home / "AppData" / "Local" / "Programs" / "Git" / "bin")
