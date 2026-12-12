"""A stdio MCP server for tests whose one tool takes as long as it is told."""

import time

from mcp.server import MCPServer

server = MCPServer("slow")


@server.tool()
def wait(seconds: float) -> str:
    """Wait, then say so."""
    time.sleep(seconds)
    return "waited"


if __name__ == "__main__":
    server.run()
