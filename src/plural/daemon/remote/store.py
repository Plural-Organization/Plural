"""What this computer decided about remote control: whether it is on, which devices may use it and
which folders they may work in. The daemon and `plural remote` both change it, so every change
reads, edits and writes under a lock, and every check reads it again."""

import fcntl
import os
import secrets
from collections.abc import Callable, Generator
from contextlib import contextmanager, suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Final, Literal

from pydantic import BaseModel, ConfigDict, ValidationError

FOLDER: Final = "remote"
OFFER_TTL: Final = timedelta(minutes=5)
MAX_DEVICES: Final = 10
MAX_PROJECTS: Final = 50


class RemoteStoreError(Exception):
    pass


class Device(BaseModel):
    model_config = ConfigDict(frozen=True)

    key: str
    name: str
    added_at: datetime


class Project(BaseModel):
    model_config = ConfigDict(frozen=True)

    id: str
    path: str

    @property
    def name(self) -> str:
        return Path(self.path).name or self.path


class RemoteState(BaseModel):
    model_config = ConfigDict(frozen=True)

    enabled: bool = False
    devices: tuple[Device, ...] = ()
    projects: tuple[Project, ...] = ()

    def device(self, key: str) -> Device | None:
        return next((item for item in self.devices if item.key == key), None)

    def project(self, project_id: str) -> Project | None:
        return next((item for item in self.projects if item.id == project_id), None)

    def allows(self, folder: str | Path) -> bool:
        """Whether a folder is a shared project or inside one, with links followed."""
        try:
            real = Path(folder).resolve()
        except OSError:
            return False
        return any(real.is_relative_to(Path(item.path)) for item in self.projects)


class Offer(BaseModel):
    """A pairing that is open: the secret on the computer's screen, and who confirms."""

    model_config = ConfigDict(frozen=True)

    secret: str
    expires_at: datetime
    # `dialog`: the daemon asks on screen. `terminal`: `plural remote pair` asks where it runs.
    confirm: Literal["dialog", "terminal"] = "dialog"


class Pending(BaseModel):
    model_config = ConfigDict(frozen=True)

    key: str
    name: str


class Decision(BaseModel):
    model_config = ConfigDict(frozen=True)

    key: str
    allow: bool


class RemoteStore:
    def __init__(
        self, data_dir: Path, *, clock: Callable[[], datetime] = lambda: datetime.now(UTC)
    ) -> None:
        self._folder = data_dir.expanduser() / FOLDER
        self._clock = clock

    def load(self) -> RemoteState:
        try:
            return RemoteState.model_validate_json((self._folder / "state.json").read_bytes())
        except FileNotFoundError:
            return RemoteState()
        except (OSError, ValidationError) as error:
            # Reading it as empty and writing over it would drop the person's choices.
            raise RemoteStoreError(f"{self._folder / 'state.json'} is damaged") from error

    def set_enabled(self, enabled: bool) -> None:
        self._change(lambda state: state.model_copy(update={"enabled": enabled}))

    def add_device(self, key: str, name: str) -> None:
        device = Device(key=key, name=name, added_at=self._clock())

        def add(state: RemoteState) -> RemoteState:
            others = tuple(item for item in state.devices if item.key != key)
            if len(others) >= MAX_DEVICES:
                raise RemoteStoreError(f"at most {MAX_DEVICES} devices: revoke one first")
            return state.model_copy(update={"devices": (*others, device)})

        self._change(add)

    def revoke(self, which: str) -> Device | None:
        """Removes the device with this key or name."""
        found: list[Device] = []

        def remove(state: RemoteState) -> RemoteState:
            matches = [item for item in state.devices if which in (item.key, item.name)]
            if len(matches) > 1:
                raise RemoteStoreError(f"{len(matches)} devices are called {which}: use the key")
            found.extend(matches)
            kept = tuple(item for item in state.devices if item not in matches)
            return state.model_copy(update={"devices": kept})

        self._change(remove)
        return found[0] if found else None

    def allow(self, folder: Path) -> Project:
        real = folder.expanduser().resolve()
        if not real.is_dir():
            raise RemoteStoreError(f"{real} is not a folder")
        if real == Path(real.anchor) or Path.home().resolve().is_relative_to(real):
            raise RemoteStoreError(f"{real} holds your whole home folder: choose a project")
        added: list[Project] = []

        def add(state: RemoteState) -> RemoteState:
            existing = next((item for item in state.projects if item.path == str(real)), None)
            if existing is not None:
                added.append(existing)
                return state
            if len(state.projects) >= MAX_PROJECTS:
                raise RemoteStoreError(f"at most {MAX_PROJECTS} projects: remove one first")
            added.append(Project(id=f"p_{secrets.token_urlsafe(9)}", path=str(real)))
            return state.model_copy(update={"projects": (*state.projects, added[0])})

        self._change(add)
        return added[0]

    def forget(self, which: str) -> bool:
        """Stops sharing the project with this id or folder."""
        before = len(self.load().projects)

        def remove(state: RemoteState) -> RemoteState:
            path = str(Path(which).expanduser().resolve())
            kept = tuple(item for item in state.projects if item.id != which and item.path != path)
            return state.model_copy(update={"projects": kept})

        self._change(remove)
        return len(self.load().projects) < before

    # --- pairing: a few small files, since the terminal and the daemon are two processes ---

    def open_offer(self, confirm: Literal["dialog", "terminal"] = "dialog") -> Offer:
        offer = Offer(
            secret=secrets.token_urlsafe(32), expires_at=self._clock() + OFFER_TTL, confirm=confirm
        )
        with self._locked():
            self._drop("pending.json", "decision.json")
            self._write("offer.json", offer)
        return offer

    def offer(self) -> Offer | None:
        found = self._read("offer.json", Offer)
        return found if found is not None and found.expires_at > self._clock() else None

    def spend_offer(self, secret: str) -> bool:
        """Uses the open offer up. True for the one caller that did."""
        with self._locked():
            found = self.offer()
            if found is None or found.secret != secret:
                return False
            self._drop("offer.json")
            return True

    def ask(self, pending: Pending) -> None:
        with self._locked():
            self._drop("decision.json")
            self._write("pending.json", pending)

    def pending(self) -> Pending | None:
        return self._read("pending.json", Pending)

    def decide(self, decision: Decision) -> None:
        with self._locked():
            self._write("decision.json", decision)

    def decision(self, key: str) -> Decision | None:
        found = self._read("decision.json", Decision)
        return found if found is not None and found.key == key else None

    def close_pairing(self) -> None:
        with self._locked():
            self._drop("offer.json", "pending.json", "decision.json")

    # --- files ---

    def _change(self, edit: Callable[[RemoteState], RemoteState]) -> None:
        with self._locked():
            self._write("state.json", edit(self.load()))

    @contextmanager
    def _locked(self) -> Generator[None]:
        self._folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        descriptor = os.open(self._folder / "lock", os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX)
            yield
        finally:
            os.close(descriptor)

    def _read[T: BaseModel](self, name: str, model: type[T]) -> T | None:
        try:
            return model.model_validate_json((self._folder / name).read_bytes())
        except (OSError, ValidationError):
            return None

    def _write(self, name: str, value: BaseModel) -> None:
        temporary = self._folder / f"{name}.tmp"
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(value.model_dump_json())
        temporary.replace(self._folder / name)

    def _drop(self, *names: str) -> None:
        for name in names:
            with suppress(FileNotFoundError):
                (self._folder / name).unlink()
