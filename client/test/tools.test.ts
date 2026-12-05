import { describe, expect, it } from "vitest";
import { bodyOf, metaOf, type ToolFacts } from "../src/tools";

const agent = (output: string): ToolFacts => ({ name: "Agent", status: "ok", subject: "explore", output, diff: null, live: "", tool: "agent" });

describe("a sub-agent call's summary", () => {
  it("reads the footer the agent tool writes after its answer", () => {
    expect(metaOf(agent("found it\n\n[explore · fast model · 12 tool calls · 3400 tokens]\n"))).toBe("fast · 12 calls · 3K tokens");
    expect(metaOf(agent("short\n\n[explore · fast model · 1 tool calls · 90 tokens]"))).toBe("fast · 1 call · 90 tokens");
  });

  it("says nothing when the footer is not the last line", () => {
    expect(metaOf(agent("[explore · fast model · 12 tool calls · 3400 tokens]\n\nand then more text"))).toBe("");
    expect(metaOf(agent("no footer at all"))).toBe("");
  });

  it("stays fast on a long answer with many brackets and no footer", () => {
    const started = performance.now();
    expect(metaOf(agent("[".repeat(200_000)))).toBe("");
    expect(metaOf(agent(`${"[ ".repeat(100_000)}\n\n`))).toBe("");
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("bodyOf", () => {
  it("drops the exit line and trailing whitespace", () => {
    expect(bodyOf("hello\n  \n\n")).toBe("hello");
  });
});
