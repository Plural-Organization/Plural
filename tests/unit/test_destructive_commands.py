"""A command that deletes or discards much at once asks the host, whatever mode the room is in."""

import pytest

from plural.core.policy.destructive import destroys
from plural.core.policy.engine import Policy, ToolInvocation, evaluate
from plural.core.policy.rules import DEFAULT_RULES, Rule, RuleSet
from plural.core.provenance import direct
from plural.protocol.models import PermissionMode, PolicyAction, Role, ToolRisk

HOST = direct("p_host", Role.HOST)

DESTROYS = [
    "rm -fr build",
    "rm -r -f build",
    "rm -R src",
    "rm --recursive --force .",
    "rm *",
    "rm -f ~",
    "sudo rm -rf /",
    "cd /tmp/x && rm -rf .",
    "ls; rm -rf node_modules",
    "FOO=1 rm -rf dist",
    "echo $(rm -rf x)",
    "find . -name '*.py' -delete",
    "find . -type f -exec rm {} +",
    "ls | xargs rm -rf",
    "git clean -fdx",
    "git clean -f",
    "git -C repo clean -fd",
    "git reset --hard HEAD~3",
    "git checkout -- .",
    "git checkout .",
    "git restore .",
    "git stash drop",
    "git stash clear",
    "git push --force origin main",
    "git push -f",
    "git push origin +main",
    "git push origin :feature",
    "git branch -D feature",
    "dd if=/dev/zero of=/dev/disk2",
    "mkfs.ext4 /dev/sda1",
    "shred secrets.txt",
    "docker system prune -af",
    "docker volume rm data",
    "kubectl delete namespace prod",
    "terraform destroy -auto-approve",
    'psql -c "DROP TABLE users"',
    "psql -c 'delete from users;'",
    "dropdb app",
    "rmdir /s /q build",
    "del /s /q *.log",
    "Remove-Item -Recurse -Force build",
    "truncate -s 0 app.log",
    "rm -rf 'unclosed",
]

HARMLESS = [
    "rm notes.txt",
    "rm -f build/output.o",
    "git status",
    "git diff",
    "git push origin feature",
    "git checkout feature",
    "git checkout -b fix/thing",
    "git restore --staged file.py",
    "git stash",
    "git stash pop",
    "git branch -d merged",
    "git clean -n",
    "git reset HEAD file.py",
    "find . -name '*.py'",
    "ls -R",
    "npm run build",
    "pytest -q",
    "grep -r 'rm -rf' docs",
    "echo 'drop it'",
    "docker ps",
    "kubectl get pods",
    "terraform plan",
    "psql -c 'select * from users where deleted_from is null'",
    "mkdir -p build",
    "cp -r a b",
]


@pytest.mark.parametrize("command", DESTROYS)
def test_a_command_that_destroys_is_seen(command: str) -> None:
    assert destroys(command) is not None, command


@pytest.mark.parametrize("command", HARMLESS)
def test_an_ordinary_command_is_left_alone(command: str) -> None:
    assert destroys(command) is None, command


def bash(command: str) -> ToolInvocation:
    return ToolInvocation(name="bash", risk=ToolRisk.EXEC, subject=command)


@pytest.mark.parametrize("mode", [PermissionMode.AUTO, PermissionMode.DANGER])
def test_no_mode_lets_a_destructive_command_run_unasked(mode: PermissionMode) -> None:
    policy = Policy(rules=DEFAULT_RULES, mode=mode)
    # An ordinary command goes through in these modes: that is what they are for.
    assert evaluate(policy, bash("npm run build"), HOST).action is PolicyAction.ALLOW
    for command in ("git clean -fdx", "rm -fr .", "cd build && rm -r .", "git reset --hard"):
        decision = evaluate(policy, bash(command), HOST)
        assert decision.action is PolicyAction.ASK, command
        assert "cannot be undone" in decision.reason
        # Nothing to remember: "always" on one of these must not let the next through.
        assert decision.suggested_patterns == ()


def test_an_allow_rule_does_not_carry_a_destructive_command_past_the_host() -> None:
    allowed = RuleSet(rules=(Rule(tool="bash", pattern="git *", action=PolicyAction.ALLOW),))
    policy = Policy(rules=DEFAULT_RULES, session=allowed)
    assert evaluate(policy, bash("git log"), HOST).action is PolicyAction.ALLOW
    assert evaluate(policy, bash("git clean -fdx"), HOST).action is PolicyAction.ASK


def test_a_deny_rule_still_denies() -> None:
    policy = Policy(rules=DEFAULT_RULES, mode=PermissionMode.AUTO)
    assert evaluate(policy, bash("rm -rf /"), HOST).action is PolicyAction.DENY
