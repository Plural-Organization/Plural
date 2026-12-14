import { expect, test } from "vitest";
import { clip } from "../src/lib/tour";

test("a mark in a scrolled list is lit only where the list shows it", () => {
  const list = { top: 100, left: 0, width: 260, height: 400 };
  // Taller than the list it scrolls in: cut at the list's bottom, not drawn over what lies below.
  expect(clip({ top: 120, left: 8, width: 244, height: 900 }, [list])).toEqual({ top: 120, left: 8, width: 244, height: 380 });
  expect(clip({ top: 40, left: 8, width: 244, height: 100 }, [list, { top: 0, left: 0, width: 1280, height: 800 }])).toEqual({ top: 100, left: 8, width: 244, height: 40 });
  expect(clip({ top: 600, left: 8, width: 10, height: 10 }, [list])).toEqual({ top: 600, left: 8, width: 10, height: 0 });
});
