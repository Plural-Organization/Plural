// What a key does where a pointer is expected.
import { expect, test } from "vitest";
import { menuPoint } from "../src/components/ui/menu.tsx";
import { arrowTo } from "../src/components/ui/segmented.tsx";

test("a menu opened with a key opens by its button, not in the corner of the window", () => {
  const currentTarget = { getBoundingClientRect: () => ({ left: 40, bottom: 80 }) as DOMRect };
  expect(menuPoint({ type: "click", detail: 0, clientX: 0, clientY: 0, currentTarget })).toEqual({ x: 40, y: 80 });
  expect(menuPoint({ type: "click", detail: 1, clientX: 5, clientY: 6, currentTarget })).toEqual({ x: 5, y: 6 });
  expect(menuPoint({ type: "contextmenu", detail: 0, clientX: 5, clientY: 6, currentTarget })).toEqual({ x: 5, y: 6 });
});

test("arrows go around a group of choices", () => {
  expect(arrowTo("ArrowRight", 2, 3)).toBe(0);
  expect(arrowTo("ArrowUp", 0, 3)).toBe(2);
  expect(arrowTo("Tab", 0, 3)).toBeNull();
  expect(arrowTo("ArrowDown", -1, 3)).toBeNull();
});
