import { expect, test } from "vitest";
import { cutAt, Pace } from "../src/components/chat/smoothText";

type Piece = [ms: number, chars: number];

// Plays a stream at `hz` frames a second: how many characters were on screen at each frame.
function play(pieces: Piece[], hz: number): { at: number; shown: number; arrived: number }[] {
  const pace = new Pace(0, 0, 0);
  const frames: { at: number; shown: number; arrived: number }[] = [];
  let arrived = 0;
  let next = 0;
  const end = pieces.at(-1)![0] / 1000;
  for (let frame = 1; frame < 60 * hz; frame += 1) {
    const at = frame / hz;
    while (next < pieces.length && pieces[next]![0] / 1000 <= at) arrived += pieces[next++]![1];
    pace.arrived(arrived, at);
    if (next === pieces.length) pace.finished();
    frames.push({ at, shown: pace.shown(at), arrived });
    if (at > end && frames.at(-1)!.shown === arrived) break;
  }
  return frames;
}

// The longest time the text on screen stood still, once it was under way and before the reply was whole.
function longestStop(frames: ReturnType<typeof play>, end: number): number {
  let since = 1;
  let longest = 0;
  for (let index = 1; index < frames.length; index += 1) {
    const { at, shown } = frames[index]!;
    if (at < 1 || at > end) continue;
    if (shown > frames[index - 1]!.shown) since = at;
    longest = Math.max(longest, at - since);
  }
  return longest;
}

// Characters added in each 100 ms, once under way.
function speeds(frames: ReturnType<typeof play>, end: number): number[] {
  const at = (time: number) => frames.findLast((frame) => frame.at <= time)?.shown ?? 0;
  const made: number[] = [];
  for (let time = 2; time + 0.1 < end; time += 0.1) made.push(at(time + 0.1) - at(time));
  return made;
}

// As measured on 2026-12-24 through Claude Code: Opus about 200 characters each 0.55 s, Sonnet 16 each 35 ms.
const opus: Piece[] = Array.from({ length: 20 }, (_, index) => [index * 550, 200]);
const sonnet: Piece[] = Array.from({ length: 280 }, (_, index) => [index * 35, 16]);

test("text that comes in bursts is written without stopping, at a nearly even speed", () => {
  for (const hz of [60, 120]) {
    const frames = play(opus, hz);
    expect(longestStop(frames, 10)).toBeLessThan(0.05);
    const made = speeds(frames, 10);
    expect(Math.min(...made)).toBeGreaterThan(20);
    expect(Math.max(...made)).toBeLessThan(55);
  }
});

test("a steady stream stays steady and is followed closely", () => {
  const frames = play(sonnet, 120);
  const late = frames.filter(({ at }) => at > 4 && at < 9).map(({ shown, arrived }) => arrived - shown);
  // At 457 characters a second: about a quarter of a second behind.
  expect(Math.max(...late)).toBeLessThan(180);
  expect(longestStop(frames, 9)).toBeLessThan(0.03);
});

test("a screen's refresh rate does not change the pace", () => {
  const slow = play(opus, 60);
  const fast = play(opus, 120);
  for (const time of [1, 3, 5, 8]) {
    const shown = (frames: typeof slow) => frames.findLast((frame) => frame.at <= time + 0.001)!.shown;
    expect(Math.abs(shown(slow) - shown(fast))).toBeLessThan(15);
  }
});

test("a whole reply is soon written out", () => {
  const frames = play(opus, 60);
  expect(frames.at(-1)!.shown).toBe(4000);
  expect(frames.at(-1)!.at - opus.at(-1)![0] / 1000).toBeLessThan(0.6);
});

test("text that came while nobody was looking, or far too much of it, is shown at once", () => {
  const away = new Pace(100, 100, 0);
  away.arrived(300, 1);
  expect(away.shown(1.016)).toBeLessThan(300);
  expect(away.shown(9)).toBe(300);
  const long = new Pace(0, 0, 0);
  long.arrived(20_000, 0.1);
  expect(long.shown(0.116)).toBe(20_000);
});

test("an emoji is never cut in half", () => {
  const text = "a😀b";
  expect([1, 2, 3, 4].map((end) => cutAt(text, end))).toEqual(["a", "a", "a😀", "a😀b"]);
});
