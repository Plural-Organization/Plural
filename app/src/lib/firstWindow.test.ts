import { describe, expect, it } from "vitest";
import { firstWindow, visitOf } from "./firstWindow";

const calm = { visit: "new", needsEngine: false, waiting: false, busy: false } as const;

describe("the first window", () => {
  it("tells someone new from someone set up before this version", () => {
    expect([null, "1", "2"].map((saved) => visitOf({ getItem: () => saved }))).toEqual(["new", "updated", "seen"]);
  });
  it("asks about an agent once, or says what is new", () => {
    expect(firstWindow(calm)).toBe("agent");
    expect(firstWindow({ ...calm, visit: "updated" })).toBe("news");
    expect(firstWindow({ ...calm, visit: "seen" })).toBeNull();
  });
  it("puts the engine before everything and an invite before the rest", () => {
    expect(firstWindow({ visit: "seen", needsEngine: true, waiting: false, busy: true })).toBe("engine");
    expect(firstWindow({ ...calm, busy: true })).toBeNull();
    expect(firstWindow({ ...calm, waiting: true })).toBeNull();
  });
});
