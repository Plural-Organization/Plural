// A site that forbids being shown in a frame leaves the preview blank; the app says so instead.
import { expect, test } from "vitest";
import { FRAMING_FORBIDDEN, refusalOf } from "../src/lib/frameRefusal";

test("a frame of the preview's own site that failed is the preview's failure", () => {
  expect(refusalOf("https://higgsfield.ai/", "https://higgsfield.ai/", FRAMING_FORBIDDEN, false)).toBe(FRAMING_FORBIDDEN);
  expect(refusalOf("https://example.com/docs", "https://example.com/", -105, false)).toBe(-105);
});

test("a site that sent its visitor on to another name of its own is still the preview while it loads", () => {
  expect(refusalOf("https://azvmotors.kz/", "https://www.azvmotors.kz/ru", FRAMING_FORBIDDEN, true)).toBe(FRAMING_FORBIDDEN);
});

test("once the preview has loaded, another site's frame failing inside it says nothing about it", () => {
  expect(refusalOf("https://example.com/", "https://ads.example.net/frame", FRAMING_FORBIDDEN, false)).toBeNull();
});

test("an address that is not one is nobody's failure", () => {
  expect(refusalOf("https://example.com/", "about:blank#blocked", FRAMING_FORBIDDEN, false)).toBeNull();
  expect(refusalOf("not an address", "https://example.com/", -27, true)).toBeNull();
});
