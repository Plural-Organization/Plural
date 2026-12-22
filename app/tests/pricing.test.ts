import { expect, test, vi } from "vitest";

vi.mock("~/lib/analytics", () => ({ trackSetting: vi.fn() }));

import { priceOf } from "../src/lib/pricing";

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
