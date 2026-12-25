"""What every agent CLI provider shares: what it is called, how to install it and sign in, which
models it offers, and finding its binary."""

import asyncio
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from pathlib import Path
from typing import ClassVar, Self

from plural.agent.providers.base import Effort, LlmEvent, LlmRequest, ProviderError
from plural.agent.providers.cli.launch import CannotStart, command
from plural.agent.providers.preset import CliAdapter, Preset
from plural.agent.providers.windows import Published, Windows
from plural.security.programs import find


class CliProvider(ABC):
    """A model behind an installed agent CLI, signed in with the CLI's own account."""

    adapter: ClassVar[CliAdapter]
    label: ClassVar[str]
    binary: ClassVar[str]
    # How to install it and sign in, for the settings screen and error messages.
    install: ClassVar[str]
    login: ClassVar[str]
    # The models offered in settings; the first is the default. None leaves the CLI's own default.
    models: ClassVar[tuple[str, ...]] = ()
    hint: ClassVar[str] = ""
    # The CLI keeps the conversation in its own session and is sent only what is new, so what
    # it was sent before must not change: old tool results are not shortened for it.
    keeps_history: ClassVar[bool] = True
    # The model is shown the pictures attached to a prompt. When not, the room is told.
    supports_images: ClassVar[bool] = True
    # How much base64 image data one prompt can carry, if the CLI has a limit; past it the model
    # is told only that images were attached, and so is the room.
    image_limit: ClassVar[int | None] = None
    # The model reads an attached PDF itself. When not, it is told only that one was attached.
    supports_documents: ClassVar[bool] = False
    # Whose models it runs, as `registry` names the vendor; new ones are offered as they come out.
    vendor: ClassVar[str] = ""
    # The CLI gives its models their whole window, so what the vendor says holds here too. Others
    # cut it to a size of their own.
    whole_window: ClassVar[bool] = False
    # The least any of its models takes, if known: assumed until the CLI says.
    least_window: ClassVar[int | None] = None
    # How hard the model can be told to think; none when the CLI has no such choice.
    efforts: ClassVar[tuple[Effort, ...]] = ()

    def __init__(
        self,
        *,
        model: str = "",
        workspace: Path,
        cli: str | None = None,
        effort: Effort | None = None,
    ) -> None:
        path = cli or find(self.binary)
        if path is None:
            raise ProviderError(
                f"{self.label} is not installed: {self.install}, then {self.login}."
            )
        self._cli_path = path
        try:
            # The program and what goes before its arguments: more than one word only for an
            # npm launcher on Windows, which is started as `node` and its script.
            self._cli = tuple(command(path))
        except CannotStart as error:
            raise ProviderError(f"{self.label} cannot be started: {error}") from error
        self._model = model or (self.models[0] if self.models else "")
        self._workspace = workspace
        self._effort = effort if effort in self.efforts else None
        # What this CLI said of its models' windows; the host puts in the one it keeps in a file.
        self.windows = Windows()
        # What the vendor publishes of this model's window; the host puts it in.
        self.published: Published | None = None

    def aside(self) -> Self:
        """The same model in a process of its own, for a small question asked while this one
        works: it waits for no turn, and the conversation this one keeps is left as it is."""
        low: Effort | None = "low" if "low" in self.efforts else None
        return type(self)(
            model=self._model, workspace=self._workspace, cli=self._cli_path, effort=low
        )

    async def context_window(self) -> int | None:
        """How many tokens the model takes: as the CLI said with an answer, now or in an earlier
        session, or as its vendor publishes it. None while nobody has said."""
        told = self.windows.get(f"{self.adapter}:{self._model}")
        if told is None and self.whole_window and self.published is not None:
            return await self.published()
        return told

    def _told_window(self, window: int | None) -> None:
        if window is not None and window > 0:
            self.windows.learn(f"{self.adapter}:{self._model}", window)

    @abstractmethod
    def stream(self, request: LlmRequest, *, cancel: asyncio.Event) -> AsyncIterator[LlmEvent]:
        """Stream the model's answer to one request."""

    @classmethod
    def preset(cls) -> Preset:
        return Preset(
            id=cls.adapter,
            label=cls.label,
            adapter=cls.adapter,
            models=cls.models,
            hint=cls.hint or f"Uses the installed {cls.label} and its own sign-in ({cls.login})",
            connection="oauth",
            efforts=cls.efforts,
            vendor=cls.vendor,
        )
