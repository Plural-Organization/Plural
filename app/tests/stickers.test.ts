// A sticker is a message whose whole text is its code, drawn by the app from a word.
import { expect, test } from "vitest";
import { printed, stickerCode, stickerOf, STICKERS, wordsOf } from "../src/lib/stickers";

test("a sticker's code names it and nothing else does", () => {
  expect(stickerOf(stickerCode("lgtm"))?.word).toBe("LGTM");
  expect(stickerOf(`  ${stickerCode("ship-it")}\n`)?.id).toBe("ship-it");
  for (const text of ["lgtm", "[[sticker:lgtm]] and more", "see [[sticker:lgtm]]", "[[sticker:no-such-one]]", "[[sticker:../../x]]", ""]) {
    expect(stickerOf(text)).toBeNull();
  }
});

test("every sticker has a code that reads back as itself, and no two share an id", () => {
  expect(new Set(STICKERS.map((sticker) => sticker.id)).size).toBe(STICKERS.length);
  for (const sticker of STICKERS) expect(stickerOf(stickerCode(sticker.id))).toBe(sticker);
});

test("a letter's cell is the face, the cells around it the halo, the rest the page", () => {
  // One cell in the middle of a 5 by 5 page, a halo one cell wide.
  const face = Array.from({ length: 25 }, (_, at) => at === 12);
  expect([...printed(face, 5, 5, 1)]).toEqual([
    0, 0, 0, 0, 0,
    0, 1, 1, 1, 0,
    0, 1, 2, 1, 0,
    0, 1, 1, 1, 0,
    0, 0, 0, 0, 0,
  ]);
});

test("the halo stops at the page's edge and never covers a letter", () => {
  const face = [true, true, false, false];
  expect([...printed(face, 2, 2, 2)]).toEqual([2, 2, 1, 1]);
});

test("where only words fit a sticker is its word, and a message is itself", () => {
  expect(wordsOf(stickerCode("lgtm"))).toBe("LGTM");
  expect(wordsOf("see [[sticker:lgtm]]")).toBe("see [[sticker:lgtm]]");
});
