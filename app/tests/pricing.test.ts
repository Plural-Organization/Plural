import { expect, test, vi } from "vitest";

vi.mock("~/lib/analytics", () => ({ trackSetting: vi.fn() }));

import { priceOf, readBudget, writeBudget, writeDefaultBudget } from "../src/lib/pricing";

test.each([
  ["claude-opus-5-6", { input: 4, output: 20, cacheRead: 0.2 }],
  ["claude-opus-5-5", { input: 4, output: 20, cacheRead: 0.2 }],
  ["claude-opus-5", { input: 5, output: 25 }],
  ["claude-sonnet-5-6", { input: 2, output: 10, cacheRead: 0.1 }],
  ["claude-sonnet-4-6", { input: 3, output: 15 }],
  ["claude-fable-5-1", { input: 10, output: 50, cacheRead: 0.25 }],
  ["claude-fable-5", { input: 10, output: 50 }],
])("%s has its own list price", (model, price) => {
  expect(priceOf(model)).toEqual(price);
});

test("a limit taken away from a room stays away, and other rooms keep the default one", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key) });
  writeDefaultBudget(5);
  writeBudget("r_1", 20);
  expect(readBudget("r_1")).toBe(20);
  writeBudget("r_1", null);
  expect(readBudget("r_1")).toBeNull();
  expect(readBudget("r_2")).toBe(5);
  vi.unstubAllGlobals();
});
