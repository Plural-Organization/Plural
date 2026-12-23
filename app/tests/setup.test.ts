// When a page in a browser keeps asking the computer whether Plural is ready.
import { expect, test, vi } from "vitest";
import { needsEngine, notReady } from "../src/state/setup.ts";

vi.mock("~/platform", () => ({ daemon: vi.fn(), shell: vi.fn() }));

test("a computer is ready once Plural is there and has nothing to complain about", () => {
  expect(notReady(null)).toBe(true);
  expect(notReady({ installed: false, command: "plural daemon", problem: null })).toBe(true);
  expect(notReady({ installed: true, command: "plural daemon", problem: "not signed in" })).toBe(true);
  expect(notReady({ installed: true, command: "plural daemon", problem: null })).toBe(false);
});

test("the desktop app opens the window about the engine only when there is none, however long it takes to answer", () => {
  expect(needsEngine(false, { engine: null, stuck: true })).toBe(false);
  expect(needsEngine(false, { engine: { installed: true, command: "plural", problem: "slow" }, stuck: false })).toBe(false);
  expect(needsEngine(false, { engine: { installed: false, command: "plural", problem: null }, stuck: false })).toBe(true);
  expect(needsEngine(true, { engine: null, stuck: true })).toBe(true);
  expect(needsEngine(true, { engine: null, stuck: false })).toBe(false);
});
