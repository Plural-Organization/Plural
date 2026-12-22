import { describe, expect, it } from "vitest";
import { chaptersOf, keepPlace, keptPlace, stepsFor } from "./onboarding";

const needs = { engine: false, hub: true, guest: false };

describe("stepsFor", () => {
  it("goes through only what the chosen way needs", () => {
    expect(stepsFor(null, "welcome", needs)).toEqual(["welcome", "fork"]);
    expect(stepsFor("solo", "welcome", needs)).toEqual(["welcome", "fork", "ai", "try", "map", "done"]);
    expect(stepsFor("team", "welcome", needs)).toEqual(["welcome", "fork", "ai", "try", "map", "team", "live", "create", "plan", "done"]);
    expect(stepsFor("invited", "welcome", needs)).toEqual(["welcome", "fork", "invite", "done"]);
  });
  it("asks for the engine where nothing works without it", () => {
    expect(stepsFor("solo", "welcome", { ...needs, engine: true })[2]).toBe("engine");
    expect(stepsFor("invited", "welcome", { ...needs, engine: true })).toContain("engine");
    // A browser lets someone invited in as a guest.
    expect(stepsFor("invited", "welcome", { ...needs, engine: true, guest: true })).not.toContain("engine");
    expect(stepsFor("team", "engine", needs)).toEqual(["engine"]);
  });
  it("makes no organization where there are none", () => {
    expect(stepsFor("team", "welcome", { ...needs, hub: false })).not.toContain("create");
  });
});

it("chaptersOf counts what is behind and open", () => {
  const steps = stepsFor("team", "welcome", needs);
  expect(chaptersOf(steps, "live")).toEqual([
    { id: "solo", of: 3, at: 3 },
    { id: "team", of: 3, at: 2 },
    { id: "plan", of: 1, at: 0 },
  ]);
  expect(chaptersOf(steps, "welcome")).toEqual([]);
});

describe("the kept place", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key) };
  };
  it("comes back after the page was left, and is gone once the first run is over", () => {
    const store = memory();
    keepPlace({ path: "team", step: "create" }, store);
    expect(keptPlace(store)).toEqual({ path: "team", step: "create" });
    keepPlace(null, store);
    expect(keptPlace(store)).toBeNull();
  });
  it("passes over what does not fit together", () => {
    const store = memory();
    store.setItem("plural.onboarding.at", '{"path":"solo","step":"create"}');
    expect(keptPlace(store)).toBeNull();
    store.setItem("plural.onboarding.at", "not json");
    expect(keptPlace(store)).toBeNull();
  });
});
