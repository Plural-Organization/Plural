import { describe, expect, it, vi } from "vitest";

vi.mock("~/i18n", () => ({ t: (key: string) => key, tx: (key: string) => key }));

const { compactedTokens } = await import("~/components/chat/Timeline");

describe("compactedTokens", () => {
  it("reads the live note, already short", () => {
    expect(compactedTokens("context compacted: 120k tokens summarized")).toBe("120k");
  });
  it("shortens the history note's raw count", () => {
    expect(compactedTokens("context compacted (118342 tokens summarized)")).toBe("118k");
    expect(compactedTokens("context compacted (1250000 tokens summarized)")).toBe("1.3m");
    expect(compactedTokens("context compacted (640 tokens summarized)")).toBe("640");
  });
  it("gives nothing for a note without a count", () => {
    expect(compactedTokens("context compacted")).toBeNull();
  });
});
