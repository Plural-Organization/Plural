// Only a picture is opened in a tab, typed as what its bytes say it is.
import { expect, test } from "vitest";
import { imageType } from "../src/lib/picture.ts";

const bytes = (...parts: (number[] | string)[]) => new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? [...part].map((char) => char.charCodeAt(0)) : part)));

test("raster pictures are known by their first bytes", () => {
  expect(imageType(bytes([0x89], "PNG\r\n\x1a\n", [0]))).toBe("image/png");
  expect(imageType(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  expect(imageType(bytes("GIF89a"))).toBe("image/gif");
  expect(imageType(bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "))).toBe("image/webp");
});

test("a page, an SVG or anything else is not a picture to open", () => {
  expect(imageType(bytes("<html><script>alert(1)</script>"))).toBeNull();
  expect(imageType(bytes('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'))).toBeNull();
  expect(imageType(bytes("RIFF", [1, 2, 3, 4], "WAVE"))).toBeNull();
  expect(imageType(new Uint8Array())).toBeNull();
});
