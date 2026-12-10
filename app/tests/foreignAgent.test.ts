// A past session from an agent this page does not know yet must not take the page down.
import { expect, test } from "vitest";
import { foreignAgent } from "../src/lib/foreign-agents.ts";

test("known agents keep their logo and name", () => {
  expect(foreignAgent("claude-code")).toEqual({ logo: "claude_code", name: "Claude Code" });
  expect(foreignAgent("codex")).toEqual({ logo: "codex_cli", name: "Codex" });
});

test("an agent a newer daemon names gets its own name instead of a crash", () => {
  expect(foreignAgent("pi")).toEqual({ logo: "pi", name: "pi" });
  expect(foreignAgent("gemini-cli")).toEqual({ logo: "gemini-cli", name: "Gemini Cli" });
  expect(foreignAgent("open-code")).toEqual({ logo: "open-code", name: "Open Code" });
  expect(foreignAgent("").name).toBe("Agent");
});
