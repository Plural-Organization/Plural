"""`task_change`, `file_note` and `channel_send`: what a person does in a channel, done by asking
their agent (ADR 0064).

Each goes out in their name to everybody in the channel, so they confirm each one, in every mode.
"""

from typing import Annotated, Final, Literal, Protocol

from pydantic import Field, model_validator

from plural.agent.tools.base import ToolArgs, ToolCtx, ToolError, ToolResult, ToolSpec, TypedTool
from plural.agent.tools.extra.team_files import FileId
from plural.agent.tools.extra.team_files import heading as file_heading
from plural.agent.tools.extra.team_tasks import (
    ChannelName,
    TasksUnavailable,
    heading,
    state_line,
)
from plural.protocol.hub import ChannelFile, TeamTask
from plural.protocol.models import ToolRisk

CHANGE_TOOL: Final = "task_change"
NOTE_TOOL: Final = "file_note"
SAY_TOOL: Final = "channel_send"

Act = Literal[
    "now",
    "later",
    "accept",
    "done",
    "drop",
    "reopen",
    "give_back",
    "resume",
    "ask_review",
    "reviewed",
    "archive",
    "restore",
]
NoteId = Annotated[str, Field(pattern=r"^fnt_[A-Za-z0-9]{1,60}$")]


class ActsDesk(Protocol):
    """Each raises `TasksUnavailable`, which says why, when nothing was changed."""

    async def act(
        self, channel: str | None, task: str | None, act: Act, person: str | None
    ) -> tuple[TeamTask, str]:
        """The task after it, and its channel's name."""
        ...

    async def rewrite(
        self, channel: str | None, task: str | None, title: str | None, text: str | None
    ) -> tuple[TeamTask, str]: ...

    async def note(
        self, file: str, body: str | None, quote: str | None, close: tuple[str, ...]
    ) -> tuple[ChannelFile, str]: ...

    async def say(self, channel: str | None, text: str) -> str:
        """Posts it and returns the channel's name."""
        ...


def _where(channel: str | None) -> str:
    return f"#{channel.lstrip('#')}" if channel else "this session's channel"


class ChangeArgs(ToolArgs):
    task: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        description="Which task: 't12'. By default the one this session was started for",
    )
    channel: ChannelName | None = Field(
        default=None, description="The channel `task` is in; this session's own by default"
    )
    act: Act | None = Field(
        default=None,
        description=(
            "now, later: move it to that list. accept: open one that an agent or an event "
            "suggested. done: close it as finished. drop: close it as not needed. reopen: open a "
            "closed one. give_back: the person took it and will not do it. resume: from review "
            "back to work. ask_review: ask `person` to look at the work. reviewed: the person "
            "looked at a colleague's work. archive, restore: put it away, bring it back"
        ),
    )
    person: str | None = Field(
        default=None, min_length=1, max_length=80, description="With ask_review: the colleague"
    )
    title: str | None = Field(default=None, min_length=1, max_length=200, pattern=r"\S")
    text: str | None = Field(
        default=None,
        min_length=1,
        max_length=8_000,
        description="The whole new text, not only what changed. Read the task first",
    )

    @model_validator(mode="after")
    def _one_change(self) -> "ChangeArgs":
        words = self.title is not None or self.text is not None
        if (self.act is not None) == words:
            raise ValueError("give either `act`, or a new `title` or `text`")
        if (self.act == "ask_review") != (self.person is not None):
            raise ValueError("`person` goes with ask_review, and only with it")
        return self


class TaskChangeTool(TypedTool[ChangeArgs]):
    spec = ToolSpec(
        name=CHANGE_TOOL,
        description=(
            "Change a task of a channel in Plural when the person asks for it: move it to now or "
            "later, close or reopen it, give it back, ask a colleague to review the work, or "
            "rewrite its title or text. They confirm each change. To take a task or to send the "
            "work for review, open its window with `open_in_plural`."
        ),
        risk=ToolRisk.EXEC,
        args_model=ChangeArgs,
    )

    def __init__(self, desk: ActsDesk) -> None:
        self._desk = desk

    def subject(self, args: ChangeArgs) -> str:
        change = args.act or "rewrite"
        whom = f" {args.person}" if args.person else ""
        return f"{args.task or 'the task of this session'}: {change}{whom}"

    async def run(self, args: ChangeArgs, ctx: ToolCtx) -> ToolResult:
        try:
            if args.act is not None:
                task, channel = await self._desk.act(args.channel, args.task, args.act, args.person)
            else:
                task, channel = await self._desk.rewrite(
                    args.channel, args.task, args.title, args.text
                )
        except TasksUnavailable as error:
            raise ToolError(str(error)) from None
        return ToolResult(f"{heading(task, channel)}\n{state_line(task)}")


class NoteArgs(ToolArgs):
    file: FileId
    text: str | None = Field(
        default=None, min_length=1, max_length=2_000, pattern=r"\S", description="The note itself"
    )
    quote: str | None = Field(
        default=None,
        min_length=1,
        max_length=500,
        description="The words of the file the note is about, copied exactly; the whole file else",
    )
    close: tuple[NoteId, ...] = Field(
        default=(), max_length=50, description="Ids of open notes to close, 'fnt_…'"
    )

    @model_validator(mode="after")
    def _says_something(self) -> "NoteArgs":
        if self.text is None and not self.close:
            raise ValueError("give the `text` of a note, or the notes to `close`")
        if self.quote is not None and self.text is None:
            raise ValueError("`quote` goes with `text`")
        return self


class FileNoteTool(TypedTool[NoteArgs]):
    spec = ToolSpec(
        name=NOTE_TOOL,
        description=(
            "Leave a note on a file of a channel in Plural, about all of it or about words in it, "
            "or close notes that are settled. The whole team sees it as the person's own, so they "
            "confirm it. Read the file with `file_read` first."
        ),
        risk=ToolRisk.EXEC,
        args_model=NoteArgs,
    )

    def __init__(self, desk: ActsDesk) -> None:
        self._desk = desk

    def subject(self, args: NoteArgs) -> str:
        what = " ".join(args.text.split())[:120] if args.text else f"close {len(args.close)}"
        return f"{args.file}: {what}"

    async def run(self, args: NoteArgs, ctx: ToolCtx) -> ToolResult:
        try:
            file, channel = await self._desk.note(args.file, args.text, args.quote, args.close)
        except TasksUnavailable as error:
            raise ToolError(str(error)) from None
        return ToolResult(
            f"{file_heading(file, channel)}\n{file.open_notes} open note(s) on it now"
        )


class SayArgs(ToolArgs):
    channel: ChannelName | None = Field(
        default=None,
        description="The channel's name: 'checkout', or 'Acme/checkout'; this session's by default",
    )
    text: str = Field(
        min_length=1,
        max_length=4_000,
        pattern=r"\S",
        description="The message, in the person's voice. '@Name' of a member notifies them",
    )


class ChannelSendTool(TypedTool[SayArgs]):
    spec = ToolSpec(
        name=SAY_TOOL,
        description=(
            "Write a message in the team chat of a channel in Plural, in the person's name. They "
            "read and confirm it before it is sent. Use it only when they ask you to write to a "
            "channel or to the team; for one colleague use `ask_colleague`."
        ),
        risk=ToolRisk.EXEC,
        args_model=SayArgs,
    )

    def __init__(self, desk: ActsDesk) -> None:
        self._desk = desk

    def subject(self, args: SayArgs) -> str:
        return f"{_where(args.channel)}: {' '.join(args.text.split())[:120]}"

    async def run(self, args: SayArgs, ctx: ToolCtx) -> ToolResult:
        try:
            channel = await self._desk.say(args.channel, args.text)
        except TasksUnavailable as error:
            raise ToolError(str(error)) from None
        return ToolResult(f"Sent to #{channel}.")
