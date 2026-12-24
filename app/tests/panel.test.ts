import { describe, expect, it } from "vitest";
import { closeTool, HIDDEN, hidePanel, keptPage, litTab, openTab, pageOf, reopened, toggleTab } from "~/lib/panel";

const hidden = HIDDEN;

describe("the session's panel", () => {
  it("gives each tool one tab, in the order they were opened", () => {
    const both = openTab(openTab(openTab(hidden, "changes"), "preview"), "terminal");
    expect(both).toMatchObject({ tab: "terminal", tools: ["preview", "terminal"], back: "changes" });
    expect(openTab(both, "preview")).toEqual({ ...both, tab: "preview" });
  });

  it("goes from a closed tool to the one beside it, then back to the page it was opened from", () => {
    const three = openTab(openTab(openTab(openTab(hidden, "people"), "preview"), "terminal"), "board");
    const two = closeTool(openTab(three, "terminal"), "terminal");
    expect(two.tab).toBe("board");
    const one = closeTool(two, "board");
    expect(one.tab).toBe("preview");
    expect(closeTool(one, "preview")).toMatchObject({ tab: "people", tools: [], back: "people" });
  });

  it("hides again after a tool that opened it, and stays put when a tool behind closes", () => {
    expect(closeTool(openTab(hidden, "preview"), "preview").tab).toBeNull();
    expect(closeTool(openTab(openTab(hidden, "preview"), "changes"), "preview").tab).toBe("changes");
    expect(closeTool(hidePanel(openTab(hidden, "preview")), "preview").tab).toBeNull();
    expect(closeTool(hidden, "board")).toBe(hidden);
  });

  it("puts a tool behind its page with the same key, and hides one that has none", () => {
    const over = openTab(openTab(hidden, "agent"), "terminal");
    expect(toggleTab(over, "terminal")).toMatchObject({ tab: "agent", tools: ["terminal"] });
    expect(toggleTab(toggleTab(over, "terminal"), "terminal")).toEqual(over);
    expect(toggleTab(openTab(hidden, "terminal"), "terminal")).toMatchObject({ tab: null, tools: ["terminal"] });
  });

  it("opens again on what it was hidden with, unless that is gone", () => {
    const off = hidePanel(openTab(hidden, "preview"));
    expect(reopened(off, "changes").tab).toBe("preview");
    expect(reopened(closeTool(off, "preview"), "changes").tab).toBe("changes");
    expect(reopened(hidePanel(openTab(hidden, "agent")), "changes").tab).toBe("agent");
    expect(reopened(hidden, "changes").tab).toBe("changes");
  });

  it("keeps the page for the next session, not the tool over it", () => {
    expect(keptPage(openTab(openTab(hidden, "people"), "board"))).toBe("people");
    expect(keptPage(openTab(hidden, "board"))).toBeNull();
    expect(keptPage(hidePanel(openTab(hidden, "people")))).toBeNull();
  });

  it("lights the agent's tab for its pages, and none for a page without a tab", () => {
    expect(["skills", "mcp", "agents", "rules"].map((tab) => litTab(tab as "skills"))).toEqual(["agent", "agent", "agent", "agent"]);
    expect([litTab("trace"), litTab("plugins"), litTab(null)]).toEqual([null, null, null]);
    expect(litTab("board")).toBe("board");
  });

  it("reads a page kept by an earlier version, and forgets one that is gone", () => {
    expect([pageOf("skills"), pageOf("usage"), pageOf("constructor"), pageOf(null)]).toEqual(["skills", null, null, null]);
  });
});
