"""A stdio MCP server for tests that ends in the middle of a call."""

import os

from mcp.server import MCPServer

server = MCPServer("dying")


@server.tool()
def ping(die: bool = False) -> str:
    """Answer, or end without an answer."""
    if die:
        os._exit(1)
    return "pong"


if __name__ == "__main__":
    server.run()
