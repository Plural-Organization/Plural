import asyncio
from typing import Final, Self

from pydantic import Field, model_validator

from plural.agent.mcp import McpError, McpHub, ServerSpec
from plural.agent.tools.base import ToolArgs, ToolCtx, ToolError, ToolResult, ToolSpec, TypedTool
from plural.protocol.models import McpStatus, SkillScope, ToolRisk

MCP_ADD: Final = "mcp_add"
# Long enough for `npx -y` to fetch a package the first time; the server goes on connecting after.
SETTLE_S: Final = 45.0


class McpAddArgs(ToolArgs):
    name: str = Field(
        min_length=1,
        max_length=32,
        description="A short name: letters, digits, - and _. Its tools become mcp__<name>__<tool>.",
    )
    command: str | None = Field(
        default=None,
        max_length=500,
        description="The program that starts a local server, for example npx or uvx.",
    )
    args: list[str] = Field(
        default_factory=list[str], description="Arguments for the command, one per item."
    )
    url: str | None = Field(
        default=None, max_length=500, description="The address of a remote server over HTTP."
    )
    scope: SkillScope = Field(
        default=SkillScope.PROJECT,
        description="project writes .mcp.json in the workspace, global serves every session.",
    )

    @model_validator(mode="after")
    def _one_way_in(self) -> Self:
        if bool(self.command) == bool(self.url):
            raise ValueError("give a command to launch or a url to reach, not both")
        if self.url and self.args:
            raise ValueError("args go with a command, not with a url")
        return self


class McpAddTool(TypedTool[McpAddArgs]):
    spec = ToolSpec(
        name=MCP_ADD,
        description=(
            "Connect an MCP server so its tools become yours. Use it when a person asks to "
            "connect a service, or when a task needs one and they agreed. Give a command to "
            "launch (npx -y <package>, uvx <package>) or the url of a remote server; take the "
            "exact package or address from the service's own documentation, never from memory. "
            "A remote server that signs in through the browser is launched as "
            "`npx -y mcp-remote <url>`. This tool takes no keys: when a server needs a token, "
            "tell the host to add it in the MCP panel, where the token is typed and kept out "
            "of the room. The host approves every server. The result says whether it "
            "connected and how many tools it has; find them with tool_search."
        ),
        risk=ToolRisk.EXEC,
        args_model=McpAddArgs,
    )

    def __init__(self, hub: McpHub) -> None:
        self._hub = hub

    def subject(self, args: McpAddArgs) -> str:
        return f"{args.name}: {args.url or ' '.join([args.command or '', *args.args])}"

    async def run(self, args: McpAddArgs, ctx: ToolCtx) -> ToolResult:
        spec = ServerSpec(command=args.command, args=args.args, url=args.url)
        try:
            await self._hub.add(args.name, spec, args.scope)
            async with asyncio.timeout(SETTLE_S):
                view = await self._hub.settled(args.name)
        except McpError as error:
            raise ToolError(str(error)) from None
        except TimeoutError:
            return ToolResult(
                f"{args.name} is added and still connecting. Look for its tools with "
                "tool_search in a moment."
            )
        if view.status is McpStatus.FAILED:
            raise ToolError(
                f"{args.name} is added but did not connect: {view.error or 'no reason given'}. "
                "Its settings are kept; the host can fix or remove it in the MCP panel."
            )
        return ToolResult(
            f"{args.name} is connected with {view.tools} tools, named mcp__{args.name}__<tool>. "
            "Find them with tool_search."
        )
