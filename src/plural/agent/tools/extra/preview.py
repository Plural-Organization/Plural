"""`preview` points the session's shared preview at a server on the host's computer or at a site.

A server on this computer (`port`, or a `localhost` address) is the host's own, like a file the
agent reads, and guests reach it through the relay. Any other address puts someone else's page in
front of every participant, so the policy asks the host first; each browser loads it directly.
"""

from typing import Final, Protocol

from pydantic import Field

from plural.agent.tools.base import ToolArgs, ToolCtx, ToolError, ToolResult, ToolSpec, TypedTool
from plural.protocol.models import PreviewView, ToolRisk
from plural.protocol.preview import (
    PREVIEW_TITLE_CHARS,
    PREVIEW_URL_CHARS,
    LocalTarget,
    PreviewAddressError,
    PreviewTarget,
    preview_target,
)

PREVIEW_TOOL: Final = "preview"


class PreviewDesk(Protocol):
    """The agent's way to the preview: the session sets it for everyone and answers with it."""

    async def show(self, target: PreviewTarget, title: str | None) -> PreviewView: ...


class AddressArgs(ToolArgs):
    url: str | None = Field(
        default=None,
        max_length=PREVIEW_URL_CHARS,
        description=(
            "An absolute http(s) address: http://localhost:5173/docs for a server on this "
            "computer, or a public site like https://example.com"
        ),
    )
    port: int | None = Field(
        default=None, ge=1, le=65535, description="A port on this computer, instead of a url"
    )


class PreviewArgs(AddressArgs):
    title: str | None = Field(
        default=None,
        min_length=1,
        max_length=PREVIEW_TITLE_CHARS,
        description="A short name for the tab; the address by default",
    )


def target_of(args: AddressArgs) -> PreviewTarget:
    if (args.url is None) == (args.port is None):
        raise ToolError("give either a url or a port")
    if args.port is not None:
        return LocalTarget(port=args.port)
    try:
        return preview_target(args.url or "")
    except PreviewAddressError as error:
        raise ToolError(f"{error}: {args.url[:200] if args.url else ''}") from None


def subject_of(target: PreviewTarget) -> str:
    """What the policy matches: `localhost:<port>/<path>` for this computer, else the full url."""
    return target.address if isinstance(target, LocalTarget) else target.url


def seen(preview: PreviewView) -> str:
    if preview.url is not None:
        return (
            f"Everyone in the session now sees {preview.url} in the preview, titled "
            f'"{preview.title}". Each person\'s browser loads that site directly; the host and the '
            "relay do not fetch it, so whether it loaded is not known here. A site that forbids "
            "being shown inside another page shows a note in its place, with a button to open "
            "it in the browser: say that it is pointed there, not that it is open."
        )
    local = f"http://localhost:{preview.port}{preview.path}"
    return (
        f'Everyone in the session now sees {local} in the preview, titled "{preview.title}". '
        "The host's window loads it from this computer; guests get it through the session's "
        "relay at the same path. If nothing listens on the port yet, start the server first."
    )


class PreviewTool(TypedTool[PreviewArgs]):
    spec = ToolSpec(
        name=PREVIEW_TOOL,
        description=(
            "Open a web page in the session's shared preview, which everyone in the room sees "
            "beside the chat: a dev server you started on this computer (port, or a localhost "
            "url with a path), or a public site by its https address. It replaces what the "
            "preview showed. A site on the internet needs the host's approval."
        ),
        risk=ToolRisk.READ,
        args_model=PreviewArgs,
        guidelines=(
            "When you start a web server the people in the room should look at, or they ask to "
            "see a page, open it with `preview` instead of telling them the address.",
            "To try a web page yourself (open it, click, type, see a picture of it or its "
            "console), find the tools with `tool_search` `browser`. After a change to a page's "
            "looks or behaviour, check it there before you say it works.",
        ),
    )

    def __init__(self, desk: PreviewDesk) -> None:
        self._desk = desk

    def subject(self, args: PreviewArgs) -> str:
        return subject_of(target_of(args))

    async def run(self, args: PreviewArgs, ctx: ToolCtx) -> ToolResult:
        return ToolResult(seen(await self._desk.show(target_of(args), args.title)))
