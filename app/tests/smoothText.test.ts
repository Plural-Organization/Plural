import { expect, test } from "vitest";
import { nextReveal } from "../src/components/chat/smoothText";

test("a stream of a few words every other frame is revealed at an even pace", () => {
  // Claude Code sends about 12 characters every 33 ms, about every second frame.
  let text = "";
  let shown = 0;
  const steps: number[] = [];
  for (let frame = 0; frame < 120; frame += 1) {
    if (frame % 2 === 0) text += "word word w ";
    const next = nextReveal(text, shown);
    steps.push(next - shown);
    shown = next;
  }
  const settled = steps.slice(40);
  // Every frame shows something, and no frame shows much more than another.
  expect(Math.min(...settled)).toBeGreaterThan(0);
  expect(Math.max(...settled) - Math.min(...settled)).toBeLessThanOrEqual(2);
  // It stays close behind: a few frames of text, not seconds.
  expect(text.length - shown).toBeLessThan(80);
});

test("the end of a reply drains, and a large backlog is shown at once", () => {
  const text = "x".repeat(100);
  let shown = 0;
  let frames = 0;
  while (shown < text.length) {
    shown = nextReveal(text, shown);
    frames += 1;
  }
  expect(frames).toBeLessThan(40);
  expect(nextReveal("y".repeat(5000), 0)).toBe(5000);
  expect(nextReveal("done", 4)).toBe(4);
});

test("an emoji is never cut in half", () => {
  const text = "a😀b";
  expect(nextReveal(text, 1)).toBe(3);
});
