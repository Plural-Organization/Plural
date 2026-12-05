import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TypingGate } from "./typing";
import type { Command } from "./protocol";

let sent: Command[];
let clock: number;
const gate = () => new TypingGate((command) => void sent.push(command), () => clock);

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  clock = 0;
});
afterEach(() => vi.useRealTimers());

const states = () => sent.map((command) => (command.type === "presence.typing" ? command.typing : null));

test("the room hears once when someone starts, not at every key", () => {
  const typing = gate();
  typing.activity("h");
  typing.activity("he");
  typing.activity("hel");
  expect(states()).toEqual([true]);
});

test("it is said again every few seconds while they go on", () => {
  const typing = gate();
  typing.activity("a");
  clock = 3500;
  typing.activity("ab");
  expect(states()).toEqual([true, true]);
});

test("a quiet moment ends it", () => {
  const typing = gate();
  typing.activity("a");
  vi.advanceTimersByTime(2600);
  expect(states()).toEqual([true, false]);
});

test("an empty box or a command is not typing", () => {
  const typing = gate();
  typing.activity("a");
  typing.activity("   ");
  expect(states()).toEqual([true, false]);
  typing.activity("/who");
  expect(states()).toEqual([true, false]);
});

test("sending stops it at once, and stopping twice says nothing more", () => {
  const typing = gate();
  typing.activity("a");
  typing.stop();
  typing.stop();
  vi.advanceTimersByTime(5000);
  expect(states()).toEqual([true, false]);
});
