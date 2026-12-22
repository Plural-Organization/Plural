import { describe, expect, it } from "vitest";
import { place } from "./tour";

const view = { width: 1200, height: 800 };
const card = { width: 300, height: 200 };

describe("place", () => {
  it("puts the card on the asked side", () => {
    expect(place({ top: 300, left: 20, width: 60, height: 40 }, "right", card, view)).toEqual({ left: 94, top: 220 });
  });
  it("flips to the other side when it does not fit", () => {
    expect(place({ top: 300, left: 1100, width: 60, height: 40 }, "right", card, view).left).toBe(1100 - 14 - 300);
    expect(place({ top: 700, left: 500, width: 60, height: 40 }, "bottom", card, view).top).toBe(700 - 14 - 200);
  });
  it("keeps the card inside the window", () => {
    const spot = place({ top: 760, left: 10, width: 40, height: 30 }, "right", card, view);
    expect(spot.top).toBe(800 - 12 - 200);
    const corner = place({ top: 10, left: 1150, width: 40, height: 30 }, "bottom", card, view);
    expect(corner.left).toBe(1200 - 12 - 300);
  });
});
