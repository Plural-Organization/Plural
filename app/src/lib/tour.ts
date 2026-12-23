// Where a lesson's hint goes: what of its button is seen, and the side its card fits on (components/Guide.tsx).

export type Side = "top" | "bottom" | "left" | "right";

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** The part of `box` that shows through every box it is clipped by: a mark inside a scrolled list is lit only where it is seen. */
export function clip(box: Box, clips: readonly Box[]): Box {
  let top = box.top;
  let left = box.left;
  let bottom = box.top + box.height;
  let right = box.left + box.width;
  for (const edge of clips) {
    top = Math.max(top, edge.top);
    left = Math.max(left, edge.left);
    bottom = Math.min(bottom, edge.top + edge.height);
    right = Math.min(right, edge.left + edge.width);
  }
  return { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

const GAP = 14;
const EDGE = 12;
const OPPOSITE = { top: "bottom", bottom: "top", left: "right", right: "left" } as const;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

/** Where the card goes beside the lit box: on the asked side, else on the first where it fits, always inside the window. */
export function place(box: Box, placement: Side, card: { width: number; height: number }, view: { width: number; height: number }): { top: number; left: number } {
  const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const at = (side: Side) =>
    side === "right"
      ? { left: box.left + box.width + GAP, top: middle.y - card.height / 2 }
      : side === "left"
        ? { left: box.left - GAP - card.width, top: middle.y - card.height / 2 }
        : side === "bottom"
          ? { top: box.top + box.height + GAP, left: middle.x - card.width / 2 }
          : { top: box.top - GAP - card.height, left: middle.x - card.width / 2 };
  const fits = (side: Side, spot: { top: number; left: number }) =>
    side === "right" ? spot.left + card.width <= view.width - EDGE : side === "left" ? spot.left >= EDGE : side === "bottom" ? spot.top + card.height <= view.height - EDGE : spot.top >= EDGE;
  const side = [placement, OPPOSITE[placement], "bottom" as const, "top" as const].find((side) => fits(side, at(side))) ?? placement;
  const spot = at(side);
  return { left: clamp(spot.left, EDGE, view.width - EDGE - card.width), top: clamp(spot.top, EDGE, view.height - EDGE - card.height) };
}
