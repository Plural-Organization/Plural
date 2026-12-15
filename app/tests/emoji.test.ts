// The full emoji picker: the set is grouped, found by words, and remembers what was used.
import { expect, test } from "vitest";
import { findEmoji, groupsOf, usedEmoji } from "../src/lib/emoji";

const RAW = {
  categories: [{ id: "people", emojis: ["+1", "joy", "missing"] }, { id: "objects", emojis: ["rocket"] }],
  emojis: {
    "+1": { id: "+1", name: "Thumbs Up", keywords: ["yes", "agree"], skins: [{ native: "👍" }, { native: "👍🏻" }] },
    joy: { id: "joy", name: "Face with Tears of Joy", keywords: ["laugh", "happy"], skins: [{ native: "😂" }] },
    rocket: { id: "rocket", name: "Rocket", keywords: ["launch", "ship"], skins: [{ native: "🚀" }] },
  },
};

test("each group holds its emoji in their first skin, and one without data is left out", () => {
  const groups = groupsOf(RAW);
  expect(groups.map((group) => [group.id, group.items.map((item) => item.native)])).toEqual([["people", ["👍", "😂"]], ["objects", ["🚀"]]]);
});

test("an emoji is found by its name, its short code or a keyword, in any case", () => {
  const groups = groupsOf(RAW);
  expect(findEmoji(groups, "ROCKET").map((item) => item.native)).toEqual(["🚀"]);
  expect(findEmoji(groups, "agree").map((item) => item.native)).toEqual(["👍"]);
  expect(findEmoji(groups, "joy").map((item) => item.native)).toEqual(["😂"]);
  expect(findEmoji(groups, "tears laugh").map((item) => item.native)).toEqual(["😂"]);
  expect(findEmoji(groups, "nothing like it")).toEqual([]);
  expect(findEmoji(groups, "  ")).toEqual([]);
});

test("a name that starts with what was typed comes before one that only holds it", () => {
  const groups = groupsOf({
    categories: [{ id: "x", emojis: ["a", "b"] }],
    emojis: {
      a: { id: "a", name: "Red Heart", keywords: [], skins: [{ native: "❤️" }] },
      b: { id: "b", name: "Heart Eyes", keywords: [], skins: [{ native: "😍" }] },
    },
  });
  expect(findEmoji(groups, "heart").map((item) => item.native)).toEqual(["😍", "❤️"]);
});

test("the emoji just used goes first and is listed once", () => {
  expect(usedEmoji("🚀", ["👍", "🚀", "😂"])).toEqual(["🚀", "👍", "😂"]);
});
