"""The box a command runs in on a Mac, by the system's own `sandbox-exec` (ADR 0052): it writes
only in the project and a temporary folder of its own, reaches no network and no other program,
and reads neither secrets nor the person's own folders."""

import os
import re
import sys
import tempfile
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Final

from plural.security.paths import real_path
from plural.security.secrets import (
    DENIED_DIRECTORIES,
    SAFE_ENV_SUFFIXES,
    WRITE_DENIED_DIRECTORIES,
    WRITE_DENIED_NAMES,
    credential_folders,
)

SANDBOX_EXEC: Final = "/usr/bin/sandbox-exec"
# What an ordinary command asks the system for. None of these starts a program outside the box.
SERVICES: Final = (
    "com.apple.system.opendirectoryd.libinfo",
    "com.apple.system.opendirectoryd.membership",
    "com.apple.system.logger",
    "com.apple.system.notification_center",
    "com.apple.logd",
    "com.apple.trustd.agent",
)
# git reads its settings from these, and settings name programs to run.
GIT_RUNS: Final = ("hooks", "config", "config.worktree", "commondir", "gitdir")
# Where Apple's tools were found and what clang made of the system's headers. Without the first,
# each `git` or `clang` of the system looks for itself for seconds.
XCODE_CACHES: Final = "^/private/var/folders/[^/]+/[^/]+/(T/xcrun_db|C/clang/)"
ENV_FILE: Final = "[.]env([.][^/]*)?"
SECRET_NAMES: Final = (
    r"[^/]*[.]pem",
    r"[^/]*[.]key",
    r"[^/]*[.]p12",
    r"id_(rsa|ecdsa|ed25519)[^/]*",
    r"[.]netrc",
    r"[.]npmrc",
    r"[.]pypirc",
)


def _any_case(pattern: str) -> str:
    """macOS opens `.VSCode` as `.vscode`, and a profile compares names as they are written. What
    stands in brackets is left alone."""
    parts = re.split(r"(\[[^\]]*\])", pattern)
    return "".join(
        part
        if part.startswith("[")
        else "".join(f"[{c.lower()}{c.upper()}]" if c.isalpha() else c for c in part)
        for part in parts
    )


def _plain(text: str) -> str:
    """A text that stands for itself in a pattern. In brackets: a profile takes no backslashes."""
    return "".join(c if c.isalnum() or c in "/_- " else f"[{c}]" for c in text)


def _regex(pattern: str) -> str:
    return f'(regex #"{pattern}")'


def _named(*names: str, under: str = "", inside: bool = True) -> str:
    """Files and folders so named, anywhere or `under` a folder, and what is in them. A rule for
    each: a profile does not take a long pattern."""
    end = "(/|$)" if inside else "$"
    start = f"^{under}/" if under else "/"
    return "\n  ".join(_regex(f"{start}{_any_case(name)}{end}") for name in names)


def _plainly(names: Iterable[str]) -> list[str]:
    return [_plain(name) for name in sorted(names)]


def _closed(names: Iterable[str], places: Mapping[str, Path]) -> str:
    """Folders so named and what is in them, wherever they are. A project may itself stand in one
    (the worktree of a session is in `.plural`): in those places only a folder of theirs counts."""
    rules: list[str] = []
    for name in sorted(names):
        word = _any_case(_plain(name))
        anywhere = _regex(f"/{word}(/|$)")
        above = {
            place: [part.casefold() for part in path.parts[:-1]].count(name)
            for place, path in places.items()
        }
        if not any(above.values()):
            rules.append(anywhere)
            continue
        elsewhere = " ".join(f'(require-not (subpath (param "{place}")))' for place in places)
        rules.append(f"(require-all {elsewhere} {anywhere})")
        for place, times in above.items():
            further = _regex("/" + f"{word}/(.*/)?" * times + f"{word}(/|$)")
            rules.append(f'(require-all (subpath (param "{place}")) {further})')
    return "\n  ".join(rules)


def profile(home: Path, root: Path, git: Path) -> str:
    """The rules, of which the last that matches a file holds. ROOT, HOME, TMP and the rest are
    given beside it, so that no path is read as a rule."""
    own = _plain(str(home))
    places = {"ROOT": root, "GIT": git}
    services = " ".join(f'(global-name "{name}")' for name in SERVICES)
    stores = "\n  ".join(
        _named(*_plainly(names), under=_plain(str(folder)))
        for folder, names in credential_folders(home)
        if names
    )
    examples = [f"[.]env[.]([^/]*[.])?{suffix}" for suffix in sorted(SAFE_ENV_SUFFIXES)]
    return f"""(version 1)
(deny default)
(allow process-exec process-fork)
(allow signal (target same-sandbox))
; Another program's environment, where its keys are, is told to who may read either of the two,
; and denying by default leaves the first open.
(deny process-info*)
(allow process-info* (target same-sandbox))
(allow sysctl-read)
(deny sysctl-read (sysctl-name-prefix "kern.procargs"))
(allow ipc-posix-sem)
(allow pseudo-tty)
(allow file-ioctl)
(allow file-map-executable)
(allow mach-lookup {services})
; Reading: the system, and the tools under the home folder's dot folders, not what the person
; keeps in the others or on other disks, nor what other programs keep in temporary folders.
(allow file-read*)
(deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath (param "HOME"))
  (subpath "/private/tmp") (subpath "/private/var/tmp") (subpath "/private/var/folders"))
(allow file-read-data {_regex(f"^{own}/[.][^/]+")} {_regex(XCODE_CACHES)})
(allow file-read-data (subpath (param "ROOT")) (subpath (param "TMP")) (subpath (param "GIT"))
  (subpath (param "TOOLS0")) (subpath (param "TOOLS1"))
  (subpath (param "TOOLS2")) (subpath (param "TOOLS3"))
  (literal (param "GITCONFIG0")) (literal (param "GITCONFIG1")))
(deny file-read-data
  {_closed(DENIED_DIRECTORIES, places)}
  {stores}
  {_named(*SECRET_NAMES, ENV_FILE, inside=False)})
(allow file-read-data
  {_named(*examples, inside=False)})
; Writing: the project, except for what makes other programs run things. `.git` itself may not be
; moved aside, changed and put back.
(allow file-write* (subpath (param "ROOT")) (subpath (param "TMP")) (subpath (param "GIT"))
  (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))
(deny file-write*
  {_closed(WRITE_DENIED_DIRECTORIES - {".git"} | DENIED_DIRECTORIES, places)}
  {_named(*_plainly(WRITE_DENIED_NAMES), "[.]git", "[.]github", ENV_FILE, inside=False)}
  {_named("[.]github/workflows")}
  {_named(*(f"[.]git/(.*/)?{name}" for name in _plainly(GIT_RUNS)))})
"""


def git_folder(root: Path) -> Path | None:
    """Where the project's repository keeps its data, when that is outside the project: it is a
    worktree, or a folder of a repository."""
    home = real_path(Path.home())
    for folder in (root, *root.parents):
        if folder == home or folder == Path(folder.anchor):
            return None
        dot = folder / ".git"
        if dot.is_dir():
            return None if folder == root else dot
        if dot.is_file():
            named = dot.read_text(encoding="utf-8", errors="replace").removeprefix("gitdir:")
            own = real_path(folder / named.strip())
            shared = own / "commondir"
            if not shared.is_file():
                return None
            common = real_path(own / shared.read_text(encoding="utf-8").strip())
            # The project's files alone say nothing: that repository has to know this worktree.
            known = common.name == ".git" and own.parent == common / "worktrees"
            return common if known and _registered(own) == real_path(dot) else None
    return None


def _registered(entry: Path) -> Path | None:
    """The `.git` that a worktree's entry in its repository says it belongs to."""
    try:
        return real_path(entry / (entry / "gitdir").read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


def tool_folders(path: str, home: Path) -> list[Path]:
    """The folders in the home folder that programs on PATH come from, dot folders aside."""
    found: list[Path] = []
    for raw in path.split(os.pathsep):
        entry = Path(raw)
        if not entry.is_absolute() or not entry.is_relative_to(home) or entry == home:
            continue
        if entry.relative_to(home).parts[0].startswith("."):
            continue
        # `bin` stands beside what its programs load, except right in the home folder.
        folder = entry if entry.parent == home else entry.parent
        if folder not in found:
            found.append(folder)
    return found[:4]


class Seatbelt:
    """Puts a command in the box. One per session: the temporary folder goes with it."""

    def __init__(self, root: Path, *, home: Path | None = None) -> None:
        self._root = real_path(root)
        self._home = real_path(home or Path.home())
        self._git = git_folder(self._root) or self._root
        self._profile = profile(self._home, self._root, self._git)
        self._folder = tempfile.TemporaryDirectory(prefix="plural-box-", ignore_cleanup_errors=True)
        self._tmp = real_path(Path(self._folder.name))

    def wrap(
        self, argv: tuple[str, ...], env: Mapping[str, str]
    ) -> tuple[tuple[str, ...], dict[str, str]]:
        tools = tool_folders(env.get("PATH", ""), self._home)
        given = {
            "ROOT": self._root,
            "HOME": self._home,
            "TMP": self._tmp,
            "GIT": self._git,
            # The person's git settings, which may be links into a folder of theirs.
            "GITCONFIG0": real_path(self._home / ".gitconfig"),
            "GITCONFIG1": real_path(self._home / ".config/git/config"),
            **{f"TOOLS{n}": tools[n] if n < len(tools) else self._root for n in range(4)},
        }
        params = (part for key, value in given.items() for part in ("-D", f"{key}={value}"))
        inside = {
            **env,
            "TMPDIR": str(self._tmp),
            "TMP": str(self._tmp),
            "TEMP": str(self._tmp),
            # Holds tokens, so the box does not read it, and npm stops at a file it cannot read.
            "NPM_CONFIG_USERCONFIG": os.devnull,
        }
        return (SANDBOX_EXEC, *params, "-p", self._profile, *argv), inside


def build_box(root: Path) -> Seatbelt | None:
    """The box for a project, or None where there is none: not a Mac, or a project that holds
    the home folder, where a box would protect nothing."""
    if sys.platform != "darwin" or not Path(SANDBOX_EXEC).is_file():
        return None
    home = real_path(Path.home())
    folders = "".join(str(folder) for folder, _ in credential_folders(home))
    if home.is_relative_to(real_path(root)) or set(folders) & set('"\\^[]'):
        return None
    return Seatbelt(root)
