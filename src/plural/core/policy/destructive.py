"""Commands that delete or discard much at once and cannot be undone.

A mode that lets commands run unasked (auto, danger), an allow rule, a trusted guest: none of
them should carry `rm -rf .` or `git clean -fdx` past the host. This module only says whether a
command is of that kind, and why; `evaluate` then asks the host whatever else holds.

It reads the command the way a shell splits it, piece by piece, so `cd build && rm -rf .` and
`sudo -u root rm -fr ~` are seen for what they run, and a commit message that only speaks of
`rm -rf` is not. It errs towards asking: a question costs a click, a wrong pass costs a folder.
"""

import re
import shlex
from typing import Final

# Where one command ends and the next begins, for text whose quotes do not close.
_SPLIT: Final = re.compile(r"&&|\|\||[;|&\n]|\$\(|`|\(")
_TIMEOUT: Final = frozenset({"-s", "-k", "--signal", "--kill-after"})
# Words that only say how the next command runs, each with its options that take a value: in
# `sudo -u root rm`, root is not the command.
_WRAPPERS: Final[dict[str, frozenset[str]]] = {
    "sudo": frozenset(
        {"-u", "-g", "-h", "-p", "-C", "-T", "-R", "-D", "-U", "-r", "-t"}
        | {"--user", "--group", "--host", "--prompt", "--chdir", "--chroot"}
    ),
    "doas": frozenset({"-u", "-C"}),
    "nice": frozenset({"-n", "--adjustment"}),
    "env": frozenset({"-u", "-C", "--unset", "--chdir"}),
    "xargs": frozenset(
        {"-n", "-I", "-J", "-L", "-P", "-R", "-S", "-a", "-d", "-E", "-s"}
        | {"--max-args", "--max-procs", "--max-lines", "--arg-file", "--delimiter"}
    ),
    "parallel": frozenset({"-j", "--jobs", "-n", "-N", "-I", "-a", "-C", "-d", "--arg-file"}),
    "timeout": _TIMEOUT,
    "gtimeout": _TIMEOUT,
    "time": frozenset({"-f", "-o"}),
    "exec": frozenset({"-a"}),
    "caffeinate": frozenset({"-t", "-w"}),
    "stdbuf": frozenset({"-i", "-o", "-e"}),
    "ionice": frozenset({"-c", "-n", "-p", "-P", "-u", "--class", "--classdata"}),
    "watch": frozenset({"-n", "--interval"}),
    "busybox": frozenset(),
    "npx": frozenset({"-p", "--package"}),
    "pnpx": frozenset({"-p", "--package"}),
    "bunx": frozenset({"-p", "--package"}),
    "command": frozenset(),
    "builtin": frozenset(),
    "nohup": frozenset(),
    "setsid": frozenset(),
    "if": frozenset(),
    "elif": frozenset(),
    "then": frozenset(),
    "else": frozenset(),
    "while": frozenset(),
    "until": frozenset(),
    "do": frozenset(),
    "{": frozenset(),
    "!": frozenset(),
}
# Of those, the ones that run it once for each thing they are given.
_FOR_EACH: Final = frozenset({"xargs", "parallel", "do"})
# What `find` and `fd` run for each thing they find comes after these.
_EXEC: Final[dict[str, frozenset[str]]] = {
    **dict.fromkeys(("find", "gfind"), frozenset({"-exec", "-execdir", "-ok", "-okdir"})),
    **dict.fromkeys(("fd", "fdfind"), frozenset({"-x", "-X", "--exec", "--exec-batch"})),
}
_SHELLS: Final = frozenset({"sh", "bash", "zsh", "dash", "ksh"})
# A shell's options that take a value: in `bash -o pipefail -c "…"`, pipefail is not the script.
_SHELL_VALUES: Final = frozenset({"-o", "+o", "-O", "+O"})
_ASSIGNMENT: Final = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_SQL: Final = re.compile(
    r"\b(drop\s+(database|schema|table)|truncate\s+table|delete\s+from\s+\w+\s*(;|$|['\"]))",
    re.IGNORECASE,
)
_DATABASE: Final = re.compile(
    r"\b(psql|mysql|mariadb|sqlite3?|duckdb|sqlcmd|cockroach|clickhouse(-client)?)\b"
)
# Programs that only search or print the text they are given: SQL in it is not run.
_READERS: Final = frozenset(
    {"grep", "egrep", "fgrep", "rg", "ag", "ack", "git", "gh", "echo", "printf", "cat"}
)
# Targets that are a whole tree of the person's: the disk, the home folder, the folder itself.
_WHOLE: Final = re.compile(r"^(/|~|\.|\.\.|\$HOME|\$\{HOME\}|\$PWD|[A-Za-z]:[\\/]?)[\\/]?\*?$")
# `git clean -nfd` only lists what would go.
_DRY_CLEAN: Final = re.compile(r"-[dfiqxX]*n[dfinqxX]*|--dry-run")

DELETES: Final = "it deletes files for good"
DISCARDS: Final = "it throws away work that was not saved anywhere else"
REWRITES: Final = "it rewrites what others already have"
WIPES: Final = "it wipes data outside the files of this project"


def _pieces(command: str) -> list[str]:
    """The commands in a line, split where the shell splits it: not inside quotes, but inside
    `$(…)` and backticks, which run in double quotes too."""
    pieces: list[str] = []
    piece = ""
    quote = ""
    at = 0
    while at < len(command):
        char = command[at]
        if quote == "'":
            quote = "" if char == "'" else quote
        elif char == "\\":
            piece += command[at : at + 2]
            at += 2
            continue
        elif char == "`" or command.startswith("$(", at):
            inside, at = _substitution(command, at)
            pieces.extend(_pieces(inside))
            piece += "_"  # something stands here: `rm -rf $(pwd)` still has a target
            continue
        elif char == '"':
            quote = "" if quote else char
        elif quote:
            pass
        elif char == "'":
            quote = char
        elif char == "#" and (not piece or piece[-1].isspace()):
            # A comment: an apostrophe in it opens no quote.
            newline = command.find("\n", at)
            at = len(command) if newline == -1 else newline
            continue
        elif char in ";|&\n()":
            pieces.append(piece)
            piece = ""
            at += 1
            continue
        piece += char
        at += 1
    if quote:
        # An unclosed quote: read it loosely instead of letting it through unread.
        return _SPLIT.split(command)
    return [*pieces, piece]


def _substitution(command: str, at: int) -> tuple[str, int]:
    """What the `$(…)` or backticks at `at` run, and where the text after them starts."""
    if command[at] == "`":
        end = command.find("`", at + 1)
        end = len(command) if end == -1 else end
        return command[at + 1 : end], end + 1
    depth = 0
    for index in range(at + 1, len(command)):
        depth += {"(": 1, ")": -1}.get(command[index], 0)
        if depth == 0:
            return command[at + 2 : index], index + 1
    return command[at + 2 :], len(command)


def _name(word: str) -> str:
    return word.rsplit("/", 1)[-1].rsplit("\\", 1)[-1].lower().removesuffix(".exe")


def _words(piece: str) -> list[str]:
    try:
        return shlex.split(piece, posix=True)
    except ValueError:
        return piece.replace('"', " ").replace("'", " ").split()


def _unwrapped(words: list[str]) -> tuple[list[str], bool]:
    """The command itself, and whether what stands before it runs it for each of many things."""
    many = False
    while words and (_name(words[0]) in _WRAPPERS or _ASSIGNMENT.match(words[0])):
        wrapper, words = _name(words[0]), words[1:]
        many = many or wrapper in _FOR_EACH
        while words and words[0].startswith("-"):
            words = words[2:] if words[0] in _WRAPPERS.get(wrapper, ()) else words[1:]
        if wrapper in {"timeout", "gtimeout"}:
            words = words[1:]  # how long
    return words, many


def _executed(args: list[str], switches: frozenset[str]) -> list[list[str]]:
    """The commands after `-exec` and its like, each up to the `;` or `+` that ends it."""
    runs: list[list[str]] = []
    run: list[str] | None = None
    for word in args:
        if run is None:
            if word in switches:
                run = []
                runs.append(run)
        elif word in {";", "+"}:
            run = None
        else:
            run.append(word)
    return runs


def _flag(words: list[str], short: str, *long: str) -> bool:
    """A short option (alone or in a cluster like -fr) or one of the long ones."""
    for word in words:
        if word.split("=", 1)[0] in long:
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
        return None if any(_DRY_CLEAN.fullmatch(word) for word in tail) else DELETES
    if verb == "reset" and "--hard" in tail:
        return DISCARDS
    if verb == "restore" and _flag(tail, "S", "--staged") and not _flag(tail, "W", "--worktree"):
        return None  # it only unstages
    if verb in {"checkout", "restore"} and (
        "--" in tail[:-1] or any(word in {".", ":/", "*"} or word.endswith("/") for word in tail)
    ):
        return DISCARDS
    if verb in {"checkout", "switch"} and _flag(tail, "f", "--force", "--discard-changes"):
        return DISCARDS
    if verb == "worktree" and tail[:1] == ["remove"] and _flag(tail[1:], "f", "--force"):
        return DISCARDS
    if verb == "stash" and tail[:1] in (["drop"], ["clear"]):
        return DISCARDS
    if verb == "push" and (
        _flag(tail, "fd", "--force", "--force-with-lease", "--mirror", "--delete")
        or any(word.startswith(("+", ":")) for word in tail if not word.startswith("-"))
    ):
        return REWRITES
    if verb == "branch" and (
        _flag(tail, "D") or (_flag(tail, "d", "--delete") and _flag(tail, "f", "--force"))
    ):
        return DISCARDS
    if verb == "rm" and _flag(tail, "f", "--force") and "--cached" not in tail:
        return DISCARDS
    if verb in {"filter-branch", "filter-repo"} or (verb == "reflog" and tail[:1] == ["expire"]):
        return REWRITES
    return None


def _script(args: list[str]) -> str:
    """The script a shell is given with `-c`: the first word that is neither an option nor an
    option's value."""
    rest = iter(args)
    for word in rest:
        if word in _SHELL_VALUES:
            next(rest, None)
        elif not word.startswith(("-", "+")):
            return word
    return ""


def _after(lowered: list[str], args: list[str], switches: set[str]) -> str | None:
    """What `cmd /c` or `powershell -Command` runs: the words after the switch, or None without
    one."""
    for index, word in enumerate(lowered):
        if word in switches:
            return " ".join(args[index + 1 :])
    return None


def _command(words: list[str], *, many: bool) -> str | None:
    """One command. `many`: it runs for each of many things, so a plain `rm` deletes them all."""
    words, each = _unwrapped(words)
    if not words:
        return None
    many = many or each
    name = _name(words[0])
    args = words[1:]
    lowered = [word.lower() for word in args]
    if name == "eval":
        return destroys(" ".join(args), many=many)
    if name in _SHELLS and _flag(args, "c"):
        # `bash -lc "…"`: what it runs is the first word that is not an option.
        return destroys(_script(args), many=many)
    if name == "cmd" and (rest := _after(lowered, args, {"/c", "/k", "//c", "//k"})) is not None:
        return destroys(rest, many=many)
    if (
        name in {"powershell", "pwsh"}
        and (rest := _after(lowered, args, {"-c", "-command", "/c", "/command"})) is not None
    ):
        return destroys(rest, many=many)
    if name in {"rm", "unlink"}:
        return DELETES if many else _rm(args)
    if name == "rimraf":
        return DELETES
    if name == "rsync" and any(word.startswith("--del") for word in args):
        return DELETES
    if name in {"rmdir", "rd", "del", "erase"} and any(word in {"/s", "/q"} for word in lowered):
        return DELETES
    if name in {"remove-item", "ri"} and any(word.startswith("-r") for word in lowered):
        return DELETES
    if name in _EXEC:
        if "-delete" in args:
            return DELETES
        found = (_command(run, many=True) for run in _executed(args, _EXEC[name]))
        return next((why for why in found if why is not None), None)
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
    if name in {"docker", "podman", "docker-compose"} and (
        "down" in lowered and not {"-v", "--volumes"}.isdisjoint(lowered)
    ):
        return WIPES
    if name == "kubectl" and lowered[:1] == ["delete"]:
        return WIPES
    if name in {"terraform", "tofu", "pulumi"} and "destroy" in lowered:
        return WIPES
    if name in {"dropdb", "dropuser"}:
        return WIPES
    return None


def destroys(command: str, *, many: bool = False) -> str | None:
    """Why this command needs a person's yes whatever the mode, or None when it does not."""
    if _SQL.search(command) and _DATABASE.search(command):
        return WIPES
    # `> file` over something that exists is left alone: every build writes files that way.
    for piece in _pieces(command):
        words = _words(piece)
        found = _command(words, many=many)
        if found is not None:
            return found
        itself, _ = _unwrapped(words)
        if itself and _SQL.search(piece) and _name(itself[0]) not in _READERS:
            return WIPES
    return None
