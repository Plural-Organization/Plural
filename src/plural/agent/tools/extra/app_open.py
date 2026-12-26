"""`open_in_plural`: the agent opens a part of the app in the host's own window (ADR 0064).

It only shows. What the person does there, such as taking a task, sending work for review or letting
somebody in, stays their own click, so it asks nobody. Only a run the host started may use it: a
guest's words do not move the host's screen.
"""

from typing import Final, Protocol

from pydantic import Field

from plural.agent.tools.base import ToolArgs, ToolCtx, ToolError, ToolResult, ToolSpec, TypedTool
from plural.protocol.models import AppPlace, ToolRisk

OPEN_TOOL: Final = "open_in_plural"

PLACES: Final[dict[AppPlace, str]] = {
    AppPlace.TERMINAL: "the person's own terminal",
    AppPlace.PREVIEW: (
        "the built-in browser with its address field; to show everyone a page use `preview`, "
        "to try one yourself `browser_open`"
    ),
    AppPlace.BOARD: "the shared board",
    AppPlace.CHANGES: "what git says has changed",
    AppPlace.CHAPTERS: "the same change told chapter by chapter",
    AppPlace.REVIEW: "the window that sends this session's task for review",
    AppPlace.TRACE: "what the runs did and spent",
    AppPlace.PEOPLE: "who is in the session, and its room settings",
    AppPlace.INVITE: "the menu with the links that let somebody into this session",
    AppPlace.CONNECTORS: "the MCP servers and connectors",
    AppPlace.SKILLS: "the skills",
    AppPlace.RULES: "the permission rules",
    AppPlace.FILE: "a file of this workspace; `target` is its path",
    AppPlace.TASK: (
        "one task of a channel, with the button that takes it; `target` is 't12', this session's "
        "own task without it"
    ),
    AppPlace.TASKS: "a channel's tasks",
    AppPlace.TEAM_FILE: "a file of a channel; `target` is its id, 'att_…'",
    AppPlace.TEAM_FILES: "a channel's files",
    AppPlace.CONTEXT: (
        "a channel's pages, its shared context; the way to them when there is no `context_search`"
    ),
    AppPlace.CHAT: "a channel's chat",
    AppPlace.INBOX: "the person's inbox",
    AppPlace.SETTINGS: "the settings",
}
# What the person has to do there themselves.
THEIRS: Final[dict[AppPlace, str]] = {
    AppPlace.REVIEW: "Nothing is sent until they press the button there. It opens once you finish.",
    AppPlace.INVITE: "Nobody is invited until they copy a link there and send it.",
    AppPlace.TASK: "It is not taken: the button that takes it is theirs to press.",
}


class NotOpened(Exception):
    """It was not opened; the message says why, for the agent."""


class AppDesk(Protocol):
    async def open(self, place: AppPlace, target: str | None, channel: str | None) -> str:
        """Asks the host's app, and returns what it was asked to show. Raises `NotOpened`."""
        ...


class OpenArgs(ToolArgs):
    what: AppPlace = Field(
        description="; ".join(f"{place.value}: {text}" for place, text in PLACES.items())
    )
    target: str | None = Field(
        default=None, min_length=1, max_length=1_000, description="Which one, where `what` says so"
    )
    channel: str | None = Field(
        default=None,
        min_length=1,
        max_length=200,
        description="The channel's name for its tasks, files, pages and chat; this session's else",
    )


class OpenInPluralTool(TypedTool[OpenArgs]):
    spec = ToolSpec(
        name=OPEN_TOOL,
        description=(
            "Open a part of Plural, the app this session runs in, on the screen of the person you "
            "work for: the terminal, the changes, a file, a task, their inbox and more. Use it "
            "when they ask to open or show one, and for what only they may do: taking a task, "
            "sending the work for review, inviting somebody."
        ),
        risk=ToolRisk.READ,
        args_model=OpenArgs,
        guidelines=(
            "The person may run all of Plural by asking you in their own words, in any language. "
            "Besides the tools you see there are, by `tool_search`: `task_list`, `task_change`, "
            "`task_hand_over`, `task_decline`, `task_attach`, `file_list`, `file_save`, "
            "`file_note`, `channel_send`, `ask_colleague`, `inbox_list`, `inbox_answer`, "
            "`board_draw` and `mcp_add`. Look for one before you say that you cannot. What has no "
            "tool you open for them with `open_in_plural`, and say what is theirs to press. When "
            "they say open or show, they mean on their screen: a file of the workspace too, and "
            "reading it out here is not that. A colleague who is not in this session is asked "
            "with `ask_colleague`.",
        ),
    )

    def __init__(self, desk: AppDesk) -> None:
        self._desk = desk

    def subject(self, args: OpenArgs) -> str:
        return f"{args.what.value}: {args.target}" if args.target else args.what.value

    async def run(self, args: OpenArgs, ctx: ToolCtx) -> ToolResult:
        try:
            shown = await self._desk.open(args.what, args.target, args.channel)
        except NotOpened as error:
            raise ToolError(str(error)) from None
        theirs = f" {THEIRS[args.what]}" if args.what in THEIRS else ""
        return ToolResult(f"Asked their Plural window to open {shown}.{theirs}")
