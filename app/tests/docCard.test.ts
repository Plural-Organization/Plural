import { expect, test, vi } from "vitest";
import { previewLines } from "../src/components/chat/DocCard";
import { along } from "../src/components/Ribbons";

vi.mock("~/i18n", () => ({ t: (text: string) => text }));

test("a card shows the last lines while they are written, and the first ones after", () => {
  const code = "a\nb\nc\nd\ne\nf\n";
  expect(previewLines(code, true)).toBe("c\nd\ne\nf");
  expect(previewLines(code, false)).toBe("a\nb\nc\nd");
});

test("a ribbon of the wallpaper goes there and back without a jump", () => {
  const there = { seconds: 10, back: false };
  expect([0, 5, 10, 15, 20].map((at) => Math.round(along(there, at) * 100) / 100)).toEqual([0, 0.5, 1, 0.5, 0]);
  expect(along({ seconds: 10, back: true }, 0)).toBe(1);
});
