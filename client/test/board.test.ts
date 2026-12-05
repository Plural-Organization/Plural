import { expect, test } from "vitest";
import { MAX_POINTS, sameLine, thin } from "../src/board";

test("a long line is thinned under the limit and keeps its ends", () => {
  const points = Array.from({ length: 9001 * 2 }, (_, index) => index / (9001 * 2));
  const thinned = thin(points);
  expect(thinned.length).toBeLessThanOrEqual(MAX_POINTS);
  expect(thinned.length % 2).toBe(0);
  expect(thinned.slice(0, 2)).toEqual(points.slice(0, 2));
  expect(thinned.slice(-2)).toEqual(points.slice(-2));
});

test("a short line is left alone", () => {
  expect(thin([0.1, 0.2, 0.3, 0.4])).toEqual([0.1, 0.2, 0.3, 0.4]);
});

test("the same line is recognised when it comes back from the host", () => {
  const line = { color: "#ffffff", width: 4, points: [0.1, 0.2, 0.3, 0.4] };
  expect(sameLine(line, { ...line, points: [...line.points] })).toBe(true);
  expect(sameLine(line, { ...line, width: 2 })).toBe(false);
});

test("the eraser touches a line, a box edge, a circle and a text, and misses empty space", async () => {
  const { touches } = await import("../src/board");
  const pen = { kind: "pen" as const, color: "#fff", width: 4, points: [0.1, 0.1, 0.3, 0.1] };
  expect(touches(pen, 0.2, 0.105, 0.01)).toBe(true);
  expect(touches(pen, 0.2, 0.2, 0.01)).toBe(false);
  const box = { kind: "rect" as const, color: "#fff", width: 2, points: [0.1, 0.1, 0.5, 0.5] };
  expect(touches(box, 0.5, 0.3, 0.01)).toBe(true);
  expect(touches(box, 0.3, 0.3, 0.01)).toBe(false);
  const ring = { kind: "ellipse" as const, color: "#fff", width: 2, points: [0.1, 0.1, 0.5, 0.5] };
  expect(touches(ring, 0.5, 0.3, 0.01)).toBe(true);
  const note = { kind: "text" as const, color: "#fff", width: 4, points: [0.1, 0.1], text: "hello" };
  expect(touches(note, 0.11, 0.11, 0.005)).toBe(true);
  expect(touches(note, 0.6, 0.6, 0.005)).toBe(false);
});

test("on dark paper a mark keeps its color, on light paper it is drawn in a deeper ink", async () => {
  const { inkOn, PAPER, COLORS } = await import("../src/board");
  for (const color of COLORS) expect(inkOn(color, "dark")).toBe(color);
  expect(inkOn("#ecebe7", "light")).toBe("#26262b");
  expect(inkOn("#B9B4FF", "light")).toBe("#5a4fd6");
  // A color from elsewhere: a pale one is darkened, a dark one and a non-hex one are left alone.
  expect(inkOn("#ffff00", "light")).toBe("#808000");
  expect(inkOn("#102030", "light")).toBe("#102030");
  expect(inkOn("hsl(10 60% 70%)", "light")).toBe("hsl(10 60% 70%)");
  expect(PAPER.dark.background).not.toBe(PAPER.light.background);
});

test("a box has four handles clockwise from the top left, a line has its two ends", async () => {
  const { lineHandles, lineHandleCursor } = await import("../src/board");
  const box = { kind: "rect" as const, color: "#fff", width: 2, points: [0.5, 0.4, 0.1, 0.2] };
  expect(lineHandles(box)).toEqual([[0.1, 0.2], [0.5, 0.2], [0.5, 0.4], [0.1, 0.4]]);
  expect([0, 1, 2, 3].map((handle) => lineHandleCursor(box, handle))).toEqual(["nwse-resize", "nesw-resize", "nwse-resize", "nesw-resize"]);
  const arrow = { kind: "arrow" as const, color: "#fff", width: 2, points: [0.1, 0.1, 0.4, 0.3] };
  expect(lineHandles(arrow)).toEqual([[0.1, 0.1], [0.4, 0.3]]);
  expect(lineHandleCursor(arrow, 1)).toBe("grab");
});

test("dragging a handle moves one end of a line, or one corner of a box and keeps it upright", async () => {
  const { resizedLine } = await import("../src/board");
  const arrow = { kind: "arrow" as const, color: "#fff", width: 2, points: [0.1, 0.1, 0.4, 0.3] };
  expect(resizedLine(arrow, 1, 0.9, 0.8)).toEqual([0.1, 0.1, 0.9, 0.8]);
  const box = { kind: "rect" as const, color: "#fff", width: 2, points: [0.1, 0.2, 0.5, 0.4] };
  expect(resizedLine(box, 2, 0.7, 0.9)).toEqual([0.1, 0.2, 0.7, 0.9]);
  // Dragged past the opposite corner, the box flips instead of turning inside out.
  expect(resizedLine(box, 0, 0.8, 0.6)).toEqual([0.5, 0.4, 0.8, 0.6]);
});
