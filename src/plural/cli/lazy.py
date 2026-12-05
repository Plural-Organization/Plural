"""A command group that imports a subcommand's module only when that command is asked for.

Every `plural-host` start used to import every subcommand (accounts, agent setup, teams, the
bridge...), and with them the whole host, to run one of them. The group knows each lazy
command's name and one-line help up front and loads the module on first use."""

from __future__ import annotations

import importlib
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, ClassVar

import typer
from typer.core import TyperCommand, TyperGroup

if TYPE_CHECKING:
    from collections.abc import Mapping


@dataclass(frozen=True)
class LazyCommand:
    module: str
    attribute: str
    help: str = ""


class LazyGroup(TyperGroup):
    lazy: ClassVar[Mapping[str, LazyCommand]] = {}

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._listing = False

    def list_commands(self, ctx: Any) -> list[str]:
        # Lazy ones first, in the order they were declared, then the ones defined in place.
        own = super().list_commands(ctx)
        return [*self.lazy, *own]

    def get_command(self, ctx: Any, cmd_name: str) -> Any:
        spec = self.lazy.get(cmd_name)
        if spec is None:
            return super().get_command(ctx, cmd_name)
        if self._listing:
            # Only the name and the help are shown: no import for the sake of --help.
            return TyperCommand(cmd_name, help=spec.help)
        return _load(cmd_name, spec)

    def format_help(self, ctx: Any, formatter: Any) -> None:
        self._listing = True
        try:
            super().format_help(ctx, formatter)
        finally:
            self._listing = False


def _load(name: str, spec: LazyCommand) -> Any:
    target = getattr(importlib.import_module(spec.module), spec.attribute)
    if isinstance(target, typer.Typer):
        command = typer.main.get_command(target)
        command.name = name
        return command
    single = typer.Typer(add_completion=False)
    single.command(name=name)(target)
    return typer.main.get_command(single)
