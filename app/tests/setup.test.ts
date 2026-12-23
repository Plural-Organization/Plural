// When a page in a browser keeps asking the computer whether Plural is ready.
import { DaemonError } from "@plural/client";
import { expect, test, vi } from "vitest";
import { hasOwnScreen, needsEngine, notReady, oneAtATime } from "../src/state/setup.ts";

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

test("an engine that is there and does not answer is told; one that is missing has its own window", () => {
  const away = new DaemonError(0, "unreachable", "cannot be reached");
  const there = { installed: true, command: "plural", problem: null };
  expect(hasOwnScreen(away, there, false)).toBe(false);
  expect(hasOwnScreen(away, { ...there, problem: "did not start" }, false)).toBe(false);
  expect(hasOwnScreen(away, { ...there, installed: false }, false)).toBe(true);
  expect(hasOwnScreen(away, null, true)).toBe(true);
  expect(hasOwnScreen(away, there, true)).toBe(false);
  expect(hasOwnScreen(new DaemonError(500, "internal", "broke"), null, true)).toBe(false);
  // The window that has it signed in says so; an engine that is, but by another service, has none.
  for (const code of ["not_linked", "bad_ticket"]) {
    expect(hasOwnScreen(new DaemonError(401, code, "no"), { ...there, problem: "not signed in" }, true)).toBe(true);
    expect(hasOwnScreen(new DaemonError(401, code, "no"), there, true)).toBe(false);
  }
});

test("asked while an answer is on its way, this computer is asked once more after it", async () => {
  const answers: (() => void)[] = [];
  const ask = vi.fn(() => new Promise<void>((resolve) => answers.push(resolve)));
  const refresh = oneAtATime(ask);
  const first = refresh();
  const signedIn = refresh();
  void refresh();
  expect(ask).toHaveBeenCalledTimes(1);
  answers[0]!();
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  answers[1]!();
  await Promise.all([first, signedIn]);
  expect(ask).toHaveBeenCalledTimes(2);
});
