import { beforeEach, describe, expect, it, vi } from "vitest";

describe("room visits", () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    });
    vi.resetModules();
  });

  it("keeps the rooms opened last first, and what was there before as seen", async () => {
    const { currentVisits, firstSight, forgetVisit, visit } = await import("../src/state/roomVisits");
    firstSight(["a", "b"], 100);
    expect(currentVisits().seen).toEqual({ a: 100, b: 100 });
    visit("b", 200);
    visit("c", 300);
    visit("b", 400);
    expect(currentVisits().recent).toEqual(["b", "c"]);
    // The order rooms came in never changes once known.
    expect(currentVisits().since).toEqual({ a: 100, b: 100, c: 300 });
    firstSight(["a"], 500);
    expect(currentVisits().seen.a).toBe(100);
    forgetVisit("c");
    expect(currentVisits().recent).toEqual(["b"]);
  });

  it("marks a room finished when its agent stops working, and only then", async () => {
    const { currentVisits, noteWork } = await import("../src/state/roomVisits");
    // First met idle: it finished before this computer knew, which is not news.
    noteWork([["a", false], ["b", true]], 100);
    expect(currentVisits().finished).toEqual({});
    // Unknown (host offline) is no finish, and the room is still at work after it.
    noteWork([["b", null]], 200);
    expect(currentVisits().finished).toEqual({});
    noteWork([["b", false]], 300);
    expect(currentVisits().finished).toEqual({ b: 300 });
    // Staying idle does not move it.
    noteWork([["b", false]], 400);
    expect(currentVisits().finished).toEqual({ b: 300 });
  });

  it("reads back what was kept", async () => {
    const first = await import("../src/state/roomVisits");
    first.visit("x", 10);
    vi.resetModules();
    const again = await import("../src/state/roomVisits");
    expect(again.currentVisits().recent).toEqual(["x"]);
  });
});
