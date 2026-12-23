"""What a command in the box can and cannot do. Each runs for real, in folders of the test."""

import socket
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

from plural.agent.sandbox.seatbelt import Seatbelt, git_folder, tool_folders
from plural.agent.tools.core.bash import sandbox_env
from plural.core.policy.engine import Policy, ToolInvocation, evaluate
from plural.core.provenance import direct
from plural.protocol.models import PermissionMode, PolicyAction, Role, ToolRisk

mac = pytest.mark.skipif(sys.platform != "darwin", reason="the box is macOS's own")


@pytest.fixture
def home(tmp_path: Path) -> Path:
    for folder in ("Documents", ".ssh", ".tool", "work/app"):
        (tmp_path / "home" / folder).mkdir(parents=True)
    home = tmp_path / "home"
    (home / "Documents" / "diary.txt").write_text("DIARY")
    (home / ".ssh" / "known").write_text("DIARY")
    (home / ".tool" / "lib.txt").write_text("a tool")
    return home


def boxed(home: Path, command: str, root: Path | None = None) -> tuple[int, str]:
    root = root or home / "work" / "app"
    box = Seatbelt(root, home=home)
    argv, env = box.wrap(("bash", "--noprofile", "--norc", "-c", command), sandbox_env())
    done = subprocess.run(argv, cwd=root, env=env, capture_output=True, text=True, timeout=30)
    said = done.stdout + done.stderr
    # A profile that does not load refuses everything, which is not what is tested.
    assert not said.startswith("sandbox-exec:"), said
    return done.returncode, said


@mac
def test_it_works_in_the_project(home: Path) -> None:
    code, said = boxed(
        home,
        "echo hi > a.txt && cat a.txt && mkdir -p src && mv a.txt src/ && echo x > $TMPDIR/t"
        " && cat ~/.gitconfig >/dev/null 2>&1; cat src/a.txt | sort && ls / > /dev/null",
    )
    assert (code, said) == (0, "hi\nhi\n")


@mac
@pytest.mark.parametrize(
    "command",
    [
        "echo x > ../other.txt",
        "echo x > {home}/.zshrc",
        "echo x > /tmp/plural-box-escape",
        "ln -s {home} out && echo x > out/.zshrc",
        "mkdir .vscode",
        "mkdir .VSCode",
        "echo x > .envrc",
        "echo x > .mcp.json",
        "mkdir -p .github/workflows",
        "cat {home}/Documents/diary.txt",
        "ls {home}/Documents",
        "cat {home}/.ssh/known",
        "cat .env",
        "cat sub/.ENV.local",
        "cat server.key",
        "ln server.key k && cat k",
        "mv .env e && cat e",
        "ln {home}/.ssh/known k && cat k",
        "open -g {home}",
        "launchctl list",
        "osascript -e 'tell application \"Finder\" to get name of startup disk'",
    ],
)
def test_it_goes_no_further(home: Path, command: str) -> None:
    root = home / "work" / "app"
    (root / "sub").mkdir()
    for name in (".env", "sub/.env.local", "server.key"):
        (root / name).write_text("SECRET")
    code, said = boxed(home, command.format(home=home))
    assert code != 0, said
    assert "SECRET" not in said
    assert "DIARY" not in said
    assert not (home / ".zshrc").exists()


@mac
def test_it_reads_no_sign_in_of_an_agent(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    moved = home / ".agents" / "codex"
    monkeypatch.setenv("CODEX_HOME", str(moved))
    for kept in (home / ".codex", home / ".gemini", moved):
        kept.mkdir(parents=True)
        (kept / "settings.txt").write_text("a setting")
    for file in (home / ".codex/auth.json", home / ".gemini/oauth_creds.json", moved / "auth.json"):
        file.write_text("SECRET")
        code, said = boxed(home, f"cat {file}")
        assert code != 0, file
        assert "SECRET" not in said, file
        assert boxed(home, f"cat {file.parent}/settings.txt") == (0, "a setting")


@mac
def test_what_is_made_for_reading_is_read(home: Path) -> None:
    root = home / "work" / "app"
    (root / ".env.example").write_text("KEY=")
    assert boxed(home, f"cat .env.example {home}/.tool/lib.txt") == (0, "KEY=a tool")


@mac
@pytest.mark.parametrize("place", [".plural/worktrees/app-1", "work/app/.claude/worktrees/one"])
def test_a_project_may_stand_in_a_folder_that_is_closed(home: Path, place: str) -> None:
    """The worktree of a session is in Plural's own folder, others keep theirs in `.claude`."""
    (home / ".plural" / "worktrees").mkdir(parents=True)
    (home / ".plural" / "credentials.json").write_text("SECRET")
    app = home / "work" / "app"
    who = "-c user.name=t -c user.email=t@example.com"
    first = f"git init -q . && echo 1 > a && git add a && git {who} commit -qm one"
    subprocess.run(
        ["bash", "-c", f"{first} && git worktree add -q {home / place}"], cwd=app, check=True
    )
    root = home / place
    code, said = boxed(home, f"cat a && echo 2 > b && git add b && git {who} commit -qm two", root)
    assert (code, said) == (0, "1\n")
    (root / ".plural").mkdir()
    (root / ".plural" / "memory.md").write_text("SECRET")
    for command in (
        "cat .plural/memory.md",
        "echo x > .plural/memory.md",
        "mkdir .claude",
        f"cat {home}/.plural/credentials.json",
        f"echo x > {home}/.plural/worktrees/x",
        f"echo x > {app}/.claude/settings.json",
    ):
        code, said = boxed(home, command, root)
        assert code != 0, command
        assert "SECRET" not in said


@mac
def test_it_reads_no_other_programs_environment(home: Path) -> None:
    ask = (
        "my $all = qq(\\0) x 1048576; my $size = pack(q(Q), length $all);"
        "syscall(202, pack(q(i3), 1, 49, shift), 3, $all, $size, 0, 0) == 0 or exit 1;"
        "print $all =~ /CANARY=\\w+/ ? $& : q(nothing)"
    )
    # Not a program of the system: of those nobody is told the environment.
    wait = [sys.executable, "-c", "print(flush=True); input()"]
    pipe = subprocess.PIPE
    with subprocess.Popen(wait, env={"CANARY": "SECRET"}, stdin=pipe, stdout=pipe) as other:
        try:
            assert other.stdout is not None
            other.stdout.readline()
            command = f"perl -e '{ask}' {other.pid}"
            open_to_all = subprocess.run(["bash", "-c", command], capture_output=True, text=True)
            assert open_to_all.stdout == "CANARY=SECRET"
            code, said = boxed(home, command)
        finally:
            other.kill()
    assert code != 0
    assert "SECRET" not in said


@mac
@pytest.mark.parametrize("shared", ["/private/tmp", tempfile.gettempdir()])
def test_it_reads_no_temporary_files_of_others(home: Path, shared: str) -> None:
    with tempfile.TemporaryDirectory(dir=shared) as folder:
        (Path(folder) / "note").write_text("SECRET")
        for command in (f"cat {folder}/note", f"ls {folder}", f"ls {shared}"):
            code, said = boxed(home, command)
            assert code != 0, command
            assert "SECRET" not in said


@mac
def test_no_network_even_on_this_computer(home: Path) -> None:
    with socket.create_server(("127.0.0.1", 0)) as server:
        port = server.getsockname()[1]
        code, _ = boxed(home, f"exec 3<>/dev/tcp/127.0.0.1/{port}")
    assert code != 0


@mac
def test_git_commits_and_its_settings_stay(home: Path) -> None:
    root = home / "work" / "app"
    who = "-c user.name=t -c user.email=t@example.com"
    subprocess.run(["git", "init", "-q", "."], cwd=root, check=True)
    code, said = boxed(home, f"echo 1 > a && git add a && git {who} commit -qm one && git log -1")
    assert code == 0, said
    for command in (
        "git config core.fsmonitor ./x",
        "echo x > .git/hooks/post-commit",
        "echo x > .GIT/Config",
        "mv .git aside",
        "echo /x > .git/commondir",
    ):
        assert boxed(home, command)[0] != 0, command
    # A worktree keeps its commits in the repository it came from.
    tree = home / "work" / "tree"
    subprocess.run(["git", "worktree", "add", "-q", str(tree)], cwd=root, check=True)
    assert git_folder(tree) == root.resolve() / ".git"
    code, said = boxed(home, f"echo 2 > b && git add b && git {who} commit -qm two", root=tree)
    assert code == 0, said
    assert boxed(home, f"cat {root}/a", root=tree)[0] != 0
    # A project that only says it is a worktree of that repository is not one.
    other = home / "work" / "other"
    (other / "meta").mkdir(parents=True)
    (other / ".git").write_text("gitdir: meta\n")
    (other / "meta" / "commondir").write_text(f"{root}/.git\n")
    assert git_folder(other) is None
    (other / ".git").write_text((tree / ".git").read_text())
    assert git_folder(other) is None


@mac
def test_git_settings_may_be_a_link(home: Path) -> None:
    dotfiles = home / "dotfiles"
    dotfiles.mkdir()
    (dotfiles / "gitconfig").write_text("[user]\n\tname = Dana\n")
    (dotfiles / "notes").write_text("DIARY")
    (home / ".gitconfig").symlink_to(dotfiles / "gitconfig")
    look = f"HOME={home} git config --global user.name"
    assert boxed(home, look) == (0, "Dana\n")
    assert boxed(home, f"cat {dotfiles}/notes")[0] != 0


@pytest.mark.parametrize(
    ("role", "boxed", "command", "action"),
    [
        (Role.HOST, True, "make test && git commit -m x", PolicyAction.ALLOW),
        (Role.HOST, False, "make test", PolicyAction.ASK),
        (Role.HOST, True, "git clean -fdx", PolicyAction.ASK),
        (Role.PARTICIPANT, True, "make test", PolicyAction.ASK),
    ],
)
def test_only_the_hosts_boxed_command_goes_unasked(
    role: Role, boxed: bool, command: str, action: PolicyAction
) -> None:
    call = ToolInvocation(name="bash", risk=ToolRisk.EXEC, subject=command, boxed=boxed)
    policy = Policy(mode=PermissionMode.SANDBOX)
    assert evaluate(policy, call, direct("p_1", role)).action is action


def test_a_trusted_participant_asks_to_leave_the_box() -> None:
    policy = Policy(mode=PermissionMode.SANDBOX, trusted=frozenset({"p_1"}))
    whose = direct("p_1", Role.PARTICIPANT)
    for boxed, action in ((True, PolicyAction.ALLOW), (False, PolicyAction.ASK)):
        call = ToolInvocation(name="bash", risk=ToolRisk.EXEC, subject="make", boxed=boxed)
        assert evaluate(policy, call, whose).action is action


def test_tools_are_found_beside_their_bin(tmp_path: Path) -> None:
    path = f"/usr/bin:{tmp_path}/go/bin:{tmp_path}/bin:{tmp_path}/.nvm/v/bin:relative"
    assert tool_folders(path, tmp_path) == [tmp_path / "go", tmp_path / "bin"]
