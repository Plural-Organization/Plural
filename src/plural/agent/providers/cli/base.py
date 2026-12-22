"""What every agent CLI provider shares: what it is called, how to install it and sign in, which
models it offers, and finding its binary."""

import asyncio
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from pathlib import Path
from typing import ClassVar

from plural.agent.providers.base import Effort, LlmEvent, LlmRequest, ProviderError
from plural.agent.providers.cli.launch import CannotStart, command
from plural.agent.providers.preset import CliAdapter, Preset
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
        try:
            # The program and what goes before its arguments: more than one word only for an
            # npm launcher on Windows, which is started as `node` and its script.
            self._cli = tuple(command(path))
        except CannotStart as error:
            raise ProviderError(f"{self.label} cannot be started: {error}") from error
        self._model = model or (self.models[0] if self.models else "")
        self._workspace = workspace
        self._effort = effort if effort in self.efforts else None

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
        )
