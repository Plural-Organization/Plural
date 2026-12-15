"""Commands that delete or discard much at once and cannot be undone.

A mode that lets commands run unasked (auto, danger), an allow rule, a trusted guest: none of
them should carry `rm -rf .` or `git clean -fdx` past the host. This module only says whether a
command is of that kind, and why; `evaluate` then asks the host whatever else holds.

It reads the command the way a shell splits it, piece by piece, so `cd build && rm -rf .` and
`sudo rm -fr ~` are seen for what they run. It errs towards asking: a question costs a click,
a wrong pass costs a folder.
"""

import re
import shlex
from typing import Final

# Where one command ends and the next begins.
_SPLIT: Final = re.compile(r"&&|\|\||[;|&\n]|\$\(|`|\(")
# Words that only say how the next command runs.
_WRAPPERS: Final = frozenset(
    {"sudo", "doas", "command", "exec", "nohup", "time", "nice", "env", "xargs", "then", "do"}
)
_ASSIGNMENT: Final = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_SQL: Final = re.compile(
    r"\b(drop\s+(database|schema|table)|truncate\s+table|delete\s+from\s+\w+\s*(;|$|['\"]))",
    re.IGNORECASE,
)
# Targets that are a whole tree of the person's: the disk, the home folder, the folder itself.
_WHOLE: Final = re.compile(r"^(/|~|\.|\.\.|\$HOME|\$\{HOME\}|\$PWD|[A-Za-z]:[\\/]?)[\\/]?\*?$")

DELETES: Final = "it deletes files for good"
DISCARDS: Final = "it throws away work that was not saved anywhere else"
REWRITES: Final = "it rewrites what others already have"
WIPES: Final = "it wipes data outside the files of this project"


def _words(piece: str) -> list[str]:
    try:
        words = shlex.split(piece, posix=True)
    except ValueError:
        # An unclosed quote: read it loosely instead of letting it through unread.
        words = piece.replace('"', " ").replace("'", " ").split()
    while words and (words[0] in _WRAPPERS or _ASSIGNMENT.match(words[0])):
        words = words[1:]
        # `sudo -u root rm`, `xargs -0 rm`: the wrapper's own options are not the command.
        while words and words[0].startswith("-"):
            words = words[1:]
    return words


def _flag(words: list[str], short: str, *long: str) -> bool:
    """A short option (alone or in a cluster like -fr) or one of the long ones."""
    for word in words:
        if word in long:
            return True
        if word.startswith("-") and not word.startswith("--") and any(c in word for c in short):
            return True
    return False


def _rm(args: list[str]) -> str | None:
    targets = [word for word in args if not word.startswith("-")]
    if _flag(args, "rR", "--recursive"):
        return DELETES
    if any("*" in target or _WHOLE.match(target) for target in targets):
        return DELETES
    return None


def _git(args: list[str]) -> str | None:
    # Options before the subcommand: `git -C path clean`.
    rest = list(args)
    while rest and rest[0].startswith("-"):
        rest = rest[2:] if rest[0] in {"-C", "-c", "--git-dir", "--work-tree"} else rest[1:]
    if not rest:
        return None
    verb, tail = rest[0], rest[1:]
    if verb == "clean" and _flag(tail, "f", "--force"):
        return DELETES
    if verb == "reset" and "--hard" in tail:
        return DISCARDS
    if verb in {"checkout", "restore"} and any(word in {".", "--", ":/", "*"} for word in tail):
        return DISCARDS
    if verb == "checkout" and _flag(tail, "f", "--force"):
        return DISCARDS
    if verb == "stash" and tail[:1] in (["drop"], ["clear"]):
        return DISCARDS
    if verb == "push" and (
        _flag(tail, "f", "--force", "--force-with-lease", "--mirror", "--delete")
        or any(word.startswith(("+", ":")) for word in tail if not word.startswith("-"))
    ):
        return REWRITES
    if verb == "branch" and _flag(tail, "D"):
        return DISCARDS
    if verb in {"filter-branch", "filter-repo"} or (verb == "reflog" and tail[:1] == ["expire"]):
        return REWRITES
    return None


def _piece(words: list[str]) -> str | None:
    if not words:
        return None
    name = words[0].rsplit("/", 1)[-1].rsplit("\\", 1)[-1].lower().removesuffix(".exe")
    args = words[1:]
    lowered = [word.lower() for word in args]
    if name in {"rm", "unlink"}:
        return _rm(args)
    if name in {"rmdir", "rd", "del", "erase"} and any(word in {"/s", "/q"} for word in lowered):
        return DELETES
    if name in {"remove-item", "ri"} and any(word.startswith("-r") for word in lowered):
        return DELETES
    if name == "find" and ("-delete" in args or ("-exec" in args and "rm" in args)):
        return DELETES
    if name == "git":
        return _git(args)
    if name in {"shred", "mkfs", "wipefs", "fdisk", "diskutil", "format"}:
        return WIPES
    if name.startswith("mkfs."):
        return WIPES
    if name == "dd" and any(word.startswith("of=") for word in args):
        return WIPES
    if name == "truncate" and _flag(args, "s", "--size"):
        return DELETES
    if name in {"docker", "podman"} and (
        "prune" in lowered or lowered[:2] in (["volume", "rm"], ["system", "reset"])
    ):
        return WIPES
    if name == "kubectl" and lowered[:1] == ["delete"]:
        return WIPES
    if name in {"terraform", "tofu", "pulumi"} and "destroy" in lowered:
        return WIPES
    if name in {"dropdb", "dropuser"}:
        return WIPES
    return None


def destroys(command: str) -> str | None:
    """Why this command needs a person's yes whatever the mode, or None when it does not."""
    if _SQL.search(command):
        return WIPES
    # `> file` over something that exists is left alone: every build writes files that way.
    for piece in _SPLIT.split(command):
        found = _piece(_words(piece.strip().strip(")")))
        if found is not None:
            return found
    return None
