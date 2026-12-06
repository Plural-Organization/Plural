import { describe, expect, it } from "vitest";
import { notePlace } from "../src/lib/frame";

const box = { width: 600, height: 600 };

describe("notePlace", () => {
  it("goes under the part, and over it near the bottom", () => {
    expect(notePlace({ left: 20, top: 40, bottom: 60 }, box)).toEqual({ left: 20, top: 68 });
    expect(notePlace({ left: 500, top: 560, bottom: 580 }, box)).toEqual({ left: 272, top: 402 });
  });

  it("follows a frame that is moved and shrunk", () => {
    expect(notePlace({ left: 100, top: 100, bottom: 200 }, box, { left: 50, top: 24, scale: 0.5 })).toEqual({ left: 100, top: 132 });
  });
});
