from collections.abc import Mapping
from fnmatch import fnmatchcase
from typing import Final, Self

from plural.protocol.models import Model, PolicyAction


class Rule(Model):
    tool: str
    pattern: str
    action: PolicyAction

    def matches(self, tool: str, subject: str) -> bool:
        if not fnmatchcase(tool, self.tool):
            return False
        if self.action is PolicyAction.ALLOW:
            return fnmatchcase(subject, self.pattern)
        # A rule that holds a call back matches without case: macOS opens `.ENV` as `.env`.
        return fnmatchcase(subject.casefold(), self.pattern.casefold())


class RuleSet(Model):
    rules: tuple[Rule, ...] = ()

    def resolve(self, tool: str, subject: str) -> PolicyAction | None:
        for rule in reversed(self.rules):
            if rule.matches(tool, subject):
                return rule.action
        return None

    @classmethod
    def from_mapping(cls, spec: Mapping[str, Mapping[str, str]]) -> Self:
        rules = tuple(
            Rule(tool=tool, pattern=pattern, action=PolicyAction(action))
            for tool, patterns in spec.items()
            for pattern, action in patterns.items()
        )
        return cls(rules=rules)


DEFAULT_RULES: Final = RuleSet.from_mapping(
    {
        "read": {"*": "allow", "*.env*": "deny", "*.pem": "deny", "*.key": "deny"},
        "grep": {"*": "allow"},
        "glob": {"*": "allow"},
        "ls": {"*": "allow"},
        # Reads what a command the person already allowed prints in the background.
        "bash_output": {"*": "allow"},
        "web_search": {"*": "ask"},
        "web_fetch": {"*": "ask"},
        "skill": {"*": "allow"},
        "agent": {"*": "allow"},
        "tool_search": {"*": "allow"},
        # The code only computes: each tool call it makes is put to these rules as its own.
        "run_code": {"*": "allow"},
        "skill_search": {"*": "allow"},
        # The board is the room's shared sketch, not the workspace: drawing on it asks no one.
        "board_view": {"*": "allow"},
        "board_draw": {"*": "allow"},
        "board_move": {"*": "allow"},
        "board_erase": {"*": "allow"},
        # The organization's own pages, read through the hub as the room's host (ADR 0027): the
        # people in the room may read them anyway. A suggestion changes nothing until a person
        # takes it in. Without a rule each of these asked the host, in auto mode too, since
        # that mode answers for changes and commands, not for a reading no rule knows.
        "context_search": {"*": "allow"},
        "context_read": {"*": "allow"},
        "context_propose": {"*": "allow"},
        "channel_read": {"*": "allow"},
        # Asking the person a question changes nothing; handing a teammate a task sends it away.
        "ask_user": {"*": "allow"},
        # A server on the host's computer is shown like a file is read; a site on the internet
        # goes in front of everyone, so the host approves it. The subject of one is its url.
        "preview": {"*": "ask", "localhost:*": "allow"},
        # A page of this computer is the person's own work, opened and tried like a test is run; a
        # site on the internet is asked about, for reading and for acting apart. The subject of an
        # act starts with the site it is done on (ADR 0065).
        "browser_open": {"*": "ask", "localhost:*": "allow"},
        "browser_look": {"*": "allow"},
        "browser_act": {"*": "ask", "localhost:*": "allow"},
        "teammate": {"*": "ask"},
        "ask_session": {"*": "ask"},
        # What is written to a colleague leaves this computer for the hub: the host reads it first.
        "ask_colleague": {"*": "ask"},
        # A task goes to a whole channel in the host's name: they read it first (ADR 0057).
        "task_create": {"*": "ask"},
        "task_attach": {"*": "ask"},
        # Work given away, or refused, in the host's name (ADR 0063).
        "task_hand_over": {"*": "ask"},
        "task_decline": {"*": "ask"},
        "task_list": {"*": "allow"},
        # A channel's files, read as its pages are; one goes out in the host's name (ADR 0062).
        "file_list": {"*": "allow"},
        "file_read": {"*": "allow"},
        "file_save": {"*": "ask"},
        "file_send": {"*": "ask"},
        # What a person does in a channel or their inbox, done by asking the agent (ADR 0064): what
        # others see is read by the host first; opening a window changes nothing.
        "task_change": {"*": "ask"},
        "file_note": {"*": "ask"},
        "channel_send": {"*": "ask"},
        "inbox_answer": {"*": "ask"},
        "inbox_list": {"*": "allow"},
        "open_in_plural": {"*": "allow"},
        "skill_install": {"*": "ask"},
        "steps": {"*": "allow"},
        "remember": {"*": "ask"},
        "write": {"*": "ask"},
        "edit": {"*": "ask"},
        "multi_edit": {"*": "ask"},
        "bash": {
            "*": "ask",
            "git status": "allow",
            "git status *": "allow",
            "git diff": "allow",
            "git diff *": "allow",
            # git takes any unambiguous start of an option: these write a file or run a program.
            "git diff *--o*": "ask",
            "git diff *--ext*": "ask",
            # A path outside the repository makes git diff read any two files, as --no-index.
            "git diff *--no-index*": "ask",
            "git diff*[ \"'=]/*": "ask",
            "git diff*[ \"'=]~*": "ask",
            "git diff *../*": "ask",
            # The same on Windows, where a path outside starts with a drive or holds a backslash.
            "git diff*[ \"'=]?:*": "ask",
            "git diff*\\*": "ask",
            "ls": "allow",
            "ls *": "allow",
            "rm -rf*": "deny",
        },
    }
)
