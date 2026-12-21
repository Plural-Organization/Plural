import { expect, test } from "vitest";
import { parseAgent } from "../src/lib/agentLabel";

test("the effort is read off the agent's label only when one was picked", () => {
  expect(parseAgent("Claude Code · claude-opus-5-5 · high")).toEqual({ label: "Claude Code", model: "claude-opus-5-5", effort: "high" });
  expect(parseAgent("Claude Code · claude-opus-5-5")).toEqual({ label: "Claude Code", model: "claude-opus-5-5", effort: "" });
  expect(parseAgent("openai · llama · local")).toEqual({ label: "openai", model: "llama · local", effort: "" });
});
