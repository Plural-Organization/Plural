import asyncio
import io
import json
import os
import re
import shutil
import tarfile
import tempfile
import urllib.parse
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path, PurePosixPath
from typing import Final, cast

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from plural.agent.media import own_text
from plural.agent.prompts import tag
from plural.protocol.models import SkillHit, SkillScope, SkillView
from plural.security.private import owner_only
from plural.security.secrets import is_denied_path

SKILL_FILE: Final = "SKILL.md"
SKILL_COMMAND: Final = "/skill:"
INSTALL_DIR: Final = (".agents", "skills")
BUILTIN_DIR: Final = Path(__file__).parent / "builtin"
SEARCH_DIRS: Final = (INSTALL_DIR, (".claude", "skills"), (".plural", "skills"))
SEARCH_URL: Final = "https://skills.sh/api/search"
ARCHIVE_URL: Final = "https://codeload.github.com/{repo}/tar.gz/HEAD"
MAX_ARCHIVE_BYTES: Final = 50 * 1024 * 1024
MAX_SKILL_BYTES: Final = 20 * 1024 * 1024
MAX_SKILL_FILES: Final = 500
MAX_DESCRIPTION: Final = 400
# What one always-on skill may add to every system prompt.
MAX_ALWAYS_CHARS: Final = 20_000
HTTP_TIMEOUT_S: Final = 30.0
NAME: Final = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
REPO: Final = re.compile(r"^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$")

Fetch = Callable[[str, int], bytes]


class SkillError(Exception):
    pass


class _Listing(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    source: str
    skill_id: str = Field(alias="skillId")
    name: str | None = None
    installs: int | None = None


class _Search(BaseModel):
    model_config = ConfigDict(extra="ignore")

    skills: list[_Listing] = Field(default_factory=list[_Listing])


@dataclass(frozen=True, slots=True)
class Skill:
    name: str
    description: str
    path: Path
    scope: SkillScope
    builtin: bool = False
    # disable-model-invocation: left out of the prompt, run only as /skill:name.
    hidden: bool = False
    # The host turned it on for every session on this computer: its instructions are in the prompt.
    always: bool = False

    def view(self) -> SkillView:
        return SkillView(
            name=self.name,
            description=self.description,
            scope=self.scope,
            builtin=self.builtin,
            hidden=self.hidden,
            always=self.always,
        )


@dataclass(frozen=True, slots=True)
class Package:
    repo: str
    skill: str | None

    def __str__(self) -> str:
        return f"{self.repo}@{self.skill}" if self.skill else self.repo


def parse_package(text: str) -> Package:
    spec = text.strip().removeprefix("https://github.com/").removesuffix(".git").strip("/")
    skill: str | None = None
    if "@" in spec:
        spec, skill = spec.split("@", 1)
    else:
        parts = spec.split("/")
        if len(parts) == 3:
            spec, skill = "/".join(parts[:2]), parts[2]
    if not REPO.match(spec) or (skill is not None and not NAME.match(skill)):
        raise SkillError(f"expected owner/repo@skill, got {text!r}")
    return Package(repo=spec, skill=skill)


def frontmatter(text: str) -> dict[str, str]:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    fields: dict[str, str] = {}
    key: str | None = None
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if key is not None and (line.startswith((" ", "\t")) or not line.strip()):
            fields[key] = f"{fields[key]} {line.strip()}".strip()
            continue
        name, colon, value = line.partition(":")
        if not colon or name.startswith((" ", "\t")):
            key = None
            continue
        key = name.strip()
        value = value.strip()
        fields[key] = "" if value in {">", "|", ">-", "|-"} else value.strip("'\"")
    return fields


def read_skill(
    directory: Path, scope: SkillScope, *, builtin: bool = False, project: Path | None = None
) -> Skill | None:
    """`project` is the one the folder was found in, if it was in one."""
    text = own_text(directory / SKILL_FILE, project)
    if text is None:
        return None
    fields = frontmatter(text)
    name = fields.get("name") or directory.name
    if not NAME.match(name):
        return None
    description = " ".join(fields.get("description", "").split())
    if len(description) > MAX_DESCRIPTION:
        description = f"{description[: MAX_DESCRIPTION - 1]}…"
    return Skill(
        name=name,
        description=description,
        path=directory,
        scope=scope,
        builtin=builtin,
        hidden=fields.get("disable-model-invocation", "").lower() == "true",
    )


def body(text: str) -> str:
    """A SKILL.md without its frontmatter."""
    lines = text.splitlines()
    if lines and lines[0].strip() == "---":
        end = next((i for i, line in enumerate(lines[1:], 1) if line.strip() == "---"), 0)
        lines = lines[end + 1 :]
    return "\n".join(lines).strip()


class SkillLibrary:
    def __init__(
        self,
        *,
        project: Path,
        home: Path,
        fetch: Fetch | None = None,
        builtin: Path | None = BUILTIN_DIR,
        hub: Path | None = None,
        switches: Path | None = None,
    ) -> None:
        # The skills the host turned on for every session, by name, kept on this computer. Only
        # the host's own choice puts a skill's text in every prompt, never the skill itself.
        self._switches = switches
        self._always: tuple[tuple[str, str], ...] = ()
        self._project = project
        # Earlier roots win a name clash, so a project or home skill can replace a built-in one.
        # The hub's (ADR 0031) come after the project's and before this computer's own.
        self._hub = hub
        self._roots = (
            *((project.joinpath(*parts), SkillScope.PROJECT, False) for parts in SEARCH_DIRS),
            *(((hub, SkillScope.GLOBAL, False),) if hub is not None else ()),
            *((home.joinpath(*parts), SkillScope.GLOBAL, False) for parts in SEARCH_DIRS),
            *(((builtin, SkillScope.GLOBAL, True),) if builtin is not None else ()),
        )
        self._targets = {
            SkillScope.PROJECT: project.joinpath(*INSTALL_DIR),
            SkillScope.GLOBAL: home.joinpath(*INSTALL_DIR),
        }
        self._fetch = fetch or _fetch
        self._skills: tuple[Skill, ...] = ()

    @property
    def skills(self) -> tuple[Skill, ...]:
        return self._skills

    def get(self, name: str) -> Skill | None:
        return next((skill for skill in self._skills if skill.name == name), None)

    def views(self) -> tuple[SkillView, ...]:
        return tuple(skill.view() for skill in self._skills)

    async def refresh(self) -> tuple[Skill, ...]:
        self._skills, self._always = await asyncio.to_thread(self._scan)
        return self._skills

    async def switch(self, name: str, *, on: bool) -> Skill:
        """Turns a skill on or off for every session on this computer."""
        skill = self.get(name)
        if skill is None:
            raise SkillError(f"no skill named {name}; installed: {self._names()}")
        if self._switches is None:
            raise SkillError("skills cannot be turned on here")
        pins = dict(self._switched_on())
        if on:
            # Only a skill installed on this computer: one a project or the organization ships
            # would decide what every session's prompt says.
            if skill.scope is not SkillScope.GLOBAL or (
                self._hub is not None and skill.path.parent == self._hub
            ):
                raise SkillError(f"{name} is not installed on this computer; add it with --global")
            # The folder that was turned on, not the name: another skill of that name, in a
            # project opened later, is not on.
            pins[name] = str(skill.path.resolve())
        elif pins.pop(name, None) is None:
            return skill
        await asyncio.to_thread(_write_pins, self._switches, pins)
        await self.refresh()
        return self.get(name) or skill

    def _switched_on(self) -> dict[str, str]:
        if self._switches is None:
            return {}
        try:
            raw = json.loads(self._switches.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        items = cast("dict[str, object]", raw).get("on") if isinstance(raw, dict) else None
        if not isinstance(items, dict):
            return {}
        pins = cast("dict[object, object]", items)
        return {
            name: path
            for name, path in pins.items()
            if isinstance(name, str) and NAME.match(name) and isinstance(path, str)
        }

    def describe(self) -> str:
        installed = [
            f"- {skill.name}: {skill.description or '(no description)'}"
            for skill in self._skills
            if not skill.hidden
        ]
        listing = tag(
            "skills",
            "\n".join(
                (
                    "Installed skills, picked by description; skill_search finds more:"
                    if installed
                    else "No skills are installed yet; skill_search finds some.",
                    *installed,
                )
            ),
        )
        if not self._always:
            return listing
        blocks = "\n\n".join(tag("skill", text, name=name) for name, text in self._always)
        always = tag(
            "always_on_skills",
            "The host turned these skills on for every session. Follow them from the first "
            "message, as if each was loaded, until the person asks you to stop one.\n\n" + blocks,
        )
        return f"{listing}\n\n{always}"

    async def expand(self, text: str) -> tuple[str, str, str]:
        """Turns `/skill:name args` into the skill's instructions followed by the args, as pi
        does, and returns the name, the args and that text."""
        name, _, args = text.removeprefix(SKILL_COMMAND).partition(" ")
        skill = self.get(name)
        if skill is None:
            raise SkillError(f"no skill named {name}; installed: {self._names()}")
        content = await asyncio.to_thread(
            own_text, skill.path / SKILL_FILE, self._project_of(skill.scope)
        )
        if content is None:
            raise SkillError(f"the {name} skill cannot be read any more")
        block = tag(
            "skill",
            f'Load its other files with skill(name="{skill.name}", file=...).\n\n{body(content)}',
            name=skill.name,
        )
        args = args.strip()
        return skill.name, args, f"{block}\n\n{args}" if args else block

    def file(self, name: str, relative: str) -> Path:
        skill = self.get(name)
        if skill is None:
            raise SkillError(f"no skill named {name}; installed: {self._names()}")
        root = skill.path.resolve()
        path = (root / relative).resolve()
        if not path.is_relative_to(root):
            raise SkillError(f"{relative} is outside the {name} skill")
        # The skill may itself stand in a folder the rules close, as an organization's does.
        if is_denied_path(path.relative_to(root)):
            raise SkillError(f"{relative} looks like a secret file")
        return path

    async def search(self, query: str, *, limit: int = 10) -> tuple[SkillHit, ...]:
        url = f"{SEARCH_URL}?{urllib.parse.urlencode({'q': query, 'limit': limit})}"
        raw = await asyncio.to_thread(self._fetch, url, 1024 * 1024)
        try:
            found = _Search.model_validate_json(raw).skills
        except ValidationError as error:
            raise SkillError("skills.sh returned an unexpected answer") from error
        hits = [
            SkillHit(
                package=f"{item.source}@{item.skill_id}",
                name=item.name or item.skill_id,
                installs=item.installs or 0,
            )
            for item in found
        ]
        return tuple(sorted(hits, key=lambda hit: -hit.installs)[:limit])

    async def install(self, package: Package, scope: SkillScope) -> Skill:
        url = ARCHIVE_URL.format(repo=package.repo)
        archive = await asyncio.to_thread(self._fetch, url, MAX_ARCHIVE_BYTES)
        target = self._targets[scope]
        installed = await asyncio.to_thread(_unpack, archive, package, target)
        # It was another text that the person turned on for every session.
        pinned = await asyncio.to_thread(installed.resolve)
        await self._switch_off(installed.name, only=str(pinned))
        await self.refresh()
        return read_skill(installed, scope) or Skill(
            name=installed.name, description="", path=installed, scope=scope
        )

    async def remove(self, name: str) -> Skill:
        skill = self.get(name)
        if skill is None:
            raise SkillError(f"no skill named {name}; installed: {self._names()}")
        if skill.builtin:
            raise SkillError(f"{name} is built into Plural and cannot be removed")
        if self._hub is not None and skill.path.parent == self._hub:
            raise SkillError(f"{name} is your organization's; turn it off for this room in Plural")
        if skill.path.parent not in self._targets.values():
            raise SkillError(f"{name} lives in {skill.path.parent}; remove it there by hand")
        await asyncio.to_thread(shutil.rmtree, skill.path)
        # Installed again later, it starts off.
        await self._switch_off(name)
        await self.refresh()
        return skill

    async def _switch_off(self, name: str, *, only: str | None = None) -> None:
        pins = self._switched_on()
        on = pins.pop(name, None)
        if self._switches is not None and on is not None and only in {None, on}:
            await asyncio.to_thread(_write_pins, self._switches, pins)

    def _project_of(self, scope: SkillScope) -> Path | None:
        return self._project if scope is SkillScope.PROJECT else None

    def _names(self) -> str:
        return ", ".join(skill.name for skill in self._skills) or "none"

    def _scan(self) -> tuple[tuple[Skill, ...], tuple[tuple[str, str], ...]]:
        found: dict[str, Skill] = {}
        for root, scope, builtin in self._roots:
            try:
                children = sorted(
                    child
                    for child in root.iterdir()
                    if child.is_dir() and not child.name.startswith(".")
                )
            except OSError:
                continue
            for child in children:
                skill = read_skill(child, scope, builtin=builtin, project=self._project_of(scope))
                if skill is not None and skill.name not in found:
                    found[skill.name] = skill
        on = self._switched_on()
        always: list[tuple[str, str]] = []
        # By name, so the prompt reads the same from run to run and its cache holds.
        for name, pinned in sorted(on.items()):
            skill = found.get(name)
            # Another folder of that name won the lookup (a project's own): it is not what was on.
            if skill is None or str(skill.path.resolve()) != pinned:
                continue
            text = own_text(skill.path / SKILL_FILE, self._project_of(skill.scope))
            if text is None:
                continue
            found[name] = replace(skill, always=True)
            always.append((name, body(text)[:MAX_ALWAYS_CHARS]))
        return tuple(found.values()), tuple(always)


def _write_pins(path: Path, pins: dict[str, str]) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", dir=path.parent, delete=False
        ) as file:
            temporary = file.name
            owner_only(file.fileno())
            json.dump({"on": dict(sorted(pins.items()))}, file, indent=2)
        os.replace(temporary, path)
        temporary = None
    except OSError as error:
        raise SkillError(f"could not save {path.name}: {error.strerror or error}") from error
    finally:
        if temporary is not None and os.path.exists(temporary):
            os.unlink(temporary)


def _fetch(url: str, limit: int) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "plural-agent"})
    try:
        with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_S) as response:
            data = response.read(limit + 1)
    except OSError as error:
        raise SkillError(f"could not reach {urllib.parse.urlsplit(url).netloc}: {error}") from error
    if len(data) > limit:
        raise SkillError(f"{url} is larger than {limit // (1024 * 1024)} MB")
    return data


def _unpack(archive: bytes, package: Package, target: Path) -> Path:
    try:
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as bundle:
            return _extract(bundle, package, target)
    except tarfile.TarError as error:
        raise SkillError(f"{package.repo} is not a readable repository archive") from error


def _extract(bundle: tarfile.TarFile, package: Package, target: Path) -> Path:
    members = bundle.getmembers()
    directory = _locate(bundle, members, package)
    files = [
        (member, PurePosixPath(member.name).relative_to(directory))
        for member in members
        if member.isfile() and PurePosixPath(member.name).is_relative_to(directory)
    ]
    if len(files) > MAX_SKILL_FILES:
        raise SkillError(f"the skill has more than {MAX_SKILL_FILES} files")
    if sum(member.size for member, _ in files) > MAX_SKILL_BYTES:
        raise SkillError("the skill is larger than 20 MB")
    name = _skill_name(bundle, directory)
    target.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{name}-", dir=target))
    try:
        for member, relative in files:
            if ".." in relative.parts or relative.is_absolute():
                raise SkillError(f"unsafe path in the archive: {member.name}")
            source = bundle.extractfile(member)
            if source is None:
                continue
            destination = staging.joinpath(*relative.parts)
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(source.read())
        final = target / name
        if final.exists():
            shutil.rmtree(final)
        staging.rename(final)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return final


def _locate(
    bundle: tarfile.TarFile, members: Sequence[tarfile.TarInfo], package: Package
) -> PurePosixPath:
    candidates = [
        PurePosixPath(member.name).parent
        for member in members
        if member.isfile() and PurePosixPath(member.name).name == SKILL_FILE
    ]
    if package.skill is None:
        if len(candidates) == 1:
            return candidates[0]
        names = sorted(_skill_name(bundle, candidate) for candidate in candidates)
        raise SkillError(
            f"{package.repo} has {len(candidates)} skills, pick one with @name: "
            f"{', '.join(names) or 'none'}"
        )
    for candidate in candidates:
        if package.skill in {_skill_name(bundle, candidate), candidate.name}:
            return candidate
    raise SkillError(f"{package.repo} has no skill named {package.skill}")


def _skill_name(bundle: tarfile.TarFile, directory: PurePosixPath) -> str:
    member = bundle.extractfile(str(directory / SKILL_FILE))
    text = member.read(64 * 1024).decode(errors="replace") if member is not None else ""
    name = frontmatter(text).get("name") or directory.name
    if not NAME.match(name):
        raise SkillError(f"the skill in {directory} has an invalid name {name!r}")
    return name
