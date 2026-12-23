import { describe, expect, it } from "vitest";
import { holdsKeys, mcpTarget, mcpToggle, shellWords } from "../src/lib/mcpTarget";

describe("shellWords", () => {
  it("keeps a quoted part as one word", () => {
    expect(shellWords(`npx -y mcp-remote http://x/mcp --header 'Authorization: Bearer abc'`)).toEqual(["npx", "-y", "mcp-remote", "http://x/mcp", "--header", "Authorization: Bearer abc"]);
    expect(shellWords(`a "b c" d\\ e "f \\"g\\""`)).toEqual(["a", "b c", "d e", 'f "g"']);
  });

  it("keeps an empty quoted word and joins what touches a quote", () => {
    expect(shellWords(`run '' --name="two words"`)).toEqual(["run", "", "--name=two words"]);
  });

  it("takes a backslash inside single quotes as it is", () => {
    expect(shellWords(`node 'C:\\tools\\server.js'`)).toEqual(["node", "C:\\tools\\server.js"]);
  });

  it("says nothing for a quote left open", () => {
    expect(shellWords(`npx 'oops`)).toBeNull();
  });
});

describe("mcpTarget", () => {
  it("reads a command with the variables set before it", () => {
    expect(mcpTarget(`  API_KEY="a b" DEBUG=1 uvx plane-mcp-server stdio `)).toEqual({ ok: true, command: "uvx", args: ["plane-mcp-server", "stdio"], env: { API_KEY: "a b", DEBUG: "1" } });
  });

  it("reads a URL with its headers", () => {
    expect(mcpTarget(`http://127.0.0.1:8765/mcp -H "Authorization: Bearer abc" --header 'X-Team: plural'`)).toEqual({ ok: true, url: "http://127.0.0.1:8765/mcp", headers: { Authorization: "Bearer abc", "X-Team": "plural" } });
    expect(mcpTarget("https://mcp.example.com/mcp")).toEqual({ ok: true, url: "https://mcp.example.com/mcp", headers: {} });
  });

  it("knows when a key was typed with the server", () => {
    const typed = [`https://x/mcp -H "Authorization: Bearer abc"`, "API_KEY=abc npx -y server", `npx -y mcp-remote https://x/mcp --header "Authorization: Bearer abc"`, "https://x/mcp", "npx -y server", "npx 'oops"];
    expect(typed.map((line) => holdsKeys(mcpTarget(line)))).toEqual([true, true, true, false, false, false]);
  });

  it("turns on what was shown, and nothing to compare where the host does not say", () => {
    expect(mcpToggle({ name: "docs", digest: "d1" }, true)).toEqual({ type: "mcp.toggle", name: "docs", enabled: true, digest: "d1" });
    expect(mcpToggle({ name: "docs", digest: "d1" }, false)).toEqual({ type: "mcp.toggle", name: "docs", enabled: false });
    expect(mcpToggle({ name: "docs", digest: null }, true)).toEqual({ type: "mcp.toggle", name: "docs", enabled: true });
  });

  it("names what is wrong instead of sending something broken", () => {
    expect(mcpTarget("   ")).toEqual({ ok: false, problem: "empty" });
    expect(mcpTarget(`npx --header 'Authorization: Bearer`)).toEqual({ ok: false, problem: "quote" });
    expect(mcpTarget("https://x/mcp Authorization: Bearer abc")).toEqual({ ok: false, problem: "header" });
    expect(mcpTarget("https://x/mcp --header no-colon")).toEqual({ ok: false, problem: "header" });
    expect(mcpTarget("KEY=1")).toEqual({ ok: false, problem: "command" });
  });
});
