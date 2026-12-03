// When a page in a browser keeps asking the computer whether Plural is ready.
import { expect, test, vi } from "vitest";
import { notReady } from "../src/state/setup.ts";

vi.mock("~/platform", () => ({ daemon: vi.fn(), shell: vi.fn() }));

test("a computer is ready once Plural is there and has nothing to complain about", () => {
  expect(notReady(null)).toBe(true);
  expect(notReady({ installed: false, command: "plural daemon", problem: null })).toBe(true);
  expect(notReady({ installed: true, command: "plural daemon", problem: "not signed in" })).toBe(true);
  expect(notReady({ installed: true, command: "plural daemon", problem: null })).toBe(false);
});
