from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from pathlib import Path, PurePath
from typing import Final, Protocol, Self, runtime_checkable

from plural.security.paths import real_path
from plural.security.secrets import is_credential_store, is_denied_path, is_write_protected

IGNORED_DIRECTORIES: Final = frozenset(
    {".git", ".hg", ".venv", "node_modules", "__pycache__", ".mypy_cache", ".ruff_cache", ".plural"}
)


class SandboxError(Exception):
    pass


class PathOutsideWorkspace(SandboxError):
    pass


class PathDenied(SandboxError):
    pass


@dataclass(frozen=True, slots=True)
class ProcResult:
    exit_code: int
    output: str
    timed_out: bool = False
    omitted_bytes: int = 0


@dataclass(frozen=True, slots=True)
class DirEntry:
    name: str
    is_dir: bool


OutputSink = Callable[[str], None]


class ExecutionBackend(Protocol):
    async def run(
        self,
        command: str,
        *,
        cwd: Path,
        env: Mapping[str, str],
        timeout: float,
        on_output: OutputSink | None = None,
    ) -> ProcResult: ...

    async def read_file(self, path: Path) -> bytes: ...

    async def write_file(self, path: Path, data: bytes) -> None: ...

    async def list_dir(self, path: Path) -> list[DirEntry]: ...

    async def walk(self, root: Path, *, limit: int) -> list[Path]: ...


class Job(Protocol):
    """A command that runs on by itself: what it printed, and a way to end it."""

    # Where what it prints goes as it comes, besides being kept; None once nobody watches.
    sink: OutputSink | None

    @property
    def done(self) -> bool: ...

    @property
    def exit_code(self) -> int | None: ...

    async def wait(self, timeout: float) -> bool:
        """True once it ended within `timeout`; it runs on either way."""
        ...

    def output(self) -> tuple[str, int]:
        """All it printed so far, and how many bytes of its start were dropped."""
        ...

    def take_unread(self) -> tuple[str, int]:
        """What it printed since the last call, and how many bytes of that were dropped."""
        ...

    async def stop(self) -> None: ...


@runtime_checkable
class Backgrounds(Protocol):
    """A backend that can leave a command running and come back to it."""

    async def start(
        self,
        command: str,
        *,
        cwd: Path,
        env: Mapping[str, str],
        on_output: OutputSink | None = None,
    ) -> Job: ...


@dataclass(frozen=True, slots=True)
class Grant:
    """A folder outside the workspace the host opened for one call."""

    root: Path
    write: bool


@dataclass(frozen=True, slots=True)
class Workspace:
    root: Path
    grants: tuple[Grant, ...] = ()
    # Write-protected files the host approved a change to, for one call.
    unlocked: tuple[Path, ...] = ()
    # The repository the project is a folder of; the project itself when it is not in one.
    checkout: Path | None = None

    @classmethod
    def at(cls, path: Path) -> Self:
        root = real_path(path.expanduser().resolve(strict=True))
        above = (folder for folder in (root, *root.parents) if (folder / ".git").exists())
        return cls(root, checkout=next(above, root))

    def granting(self, folder: Path, *, write: bool) -> Self:
        return replace(self, grants=(*self.grants, Grant(folder, write)))

    def unlocking(self, path: Path) -> Self:
        return replace(self, unlocked=(*self.unlocked, path))

    def write_protected(self, raw: str) -> Path | None:
        """The file a write to `raw` would change, when only the host may approve that change."""
        candidate = real_path(self.root / raw)
        if not candidate.is_relative_to(self.root) and self._grant_for(candidate) is None:
            return None
        return candidate if is_write_protected(self._judged(candidate)) else None

    def outside(self, raw: str) -> Path | None:
        """The folder a path needs opened, or None when it is inside the workspace or a grant."""
        candidate = real_path(self.root / raw)
        if candidate.is_relative_to(self.root) or self._grant_for(candidate) is not None:
            return None
        return candidate if candidate.is_dir() else candidate.parent

    def resolve(self, raw: str, *, write: bool = False) -> Path:
        candidate = real_path(self.root / raw)
        if not candidate.is_relative_to(self.root):
            grant = self._grant_for(candidate)
            if grant is None:
                raise PathOutsideWorkspace(f"{raw} is outside the workspace")
            if write and not grant.write:
                raise PathOutsideWorkspace(f"{raw} is open for reading only")
        if self.closed(candidate):
            raise PathDenied(f"{raw} is protected")
        if write and candidate not in self.unlocked and is_write_protected(self._judged(candidate)):
            raise PathDenied(f"{raw} makes other programs run things: the host approves changes")
        return candidate

    def relative(self, path: Path) -> str:
        """The path from the workspace root, or the whole path for a folder opened outside it."""
        if path.is_relative_to(self.root):
            return path.relative_to(self.root).as_posix()
        return path.as_posix()

    def is_denied(self, path: Path) -> bool:
        # A walk lists links by their own name; judge the file they open, like `resolve` does.
        path = real_path(path)
        if not path.is_relative_to(self.root) and self._grant_for(path) is None:
            return True
        return self.closed(path)

    def closed(self, path: Path) -> bool:
        """Whether nobody may open it, a whole folder or one file, whatever the host says."""
        # A credential store is judged by where it is: a folder opened above it does not open it.
        return is_denied_path(self._judged(path)) or is_credential_store(path)

    def _grant_for(self, path: Path) -> Grant | None:
        return next((grant for grant in self.grants if path.is_relative_to(grant.root)), None)

    def _judged(self, path: Path) -> PurePath:
        """What the rules about names are asked about. The project may itself stand in a folder
        they close, as a session's own worktree does, so in it that is the path from its root,
        and in the rest of its repository the path from there. Anywhere else it is the whole path:
        a folder opened there may be a part of what they close, as `.git` is of `.git/config`."""
        for top in (self.root, self.checkout):
            if top is not None and path.is_relative_to(top):
                return path.relative_to(top)
        return path


class NoBash(Exception):
    """Commands run in bash, and this computer has none Plural can use. The message says what
    to install, for the model to pass on."""
