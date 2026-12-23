// In Chinese, Japanese and Korean the Enter that ends a word being composed is not the Enter that sends, saves or deletes.
import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";

const src = new URL("../src/", import.meta.url);

test("Enter in a text field waits for the word being composed", () => {
  const eager: string[] = [];
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    // The page editor's library keeps such keys to itself, and a link is not composed.
    if (!file.endsWith(".tsx") || /PageEditor|JoinDialog/.test(file)) continue;
    const text = readFileSync(new URL(file, src), "utf8");
    for (const { index } of text.matchAll(/event\.key [!=]== "Enter"/g)) {
      const handler = [...text.slice(0, index).matchAll(/\(event(?::[^)]*)?\) =>/g)].at(-1)?.index ?? 0;
      const read = text.slice(handler, text.indexOf("\n", index));
      if (!/isComposing|event\.metaKey \|\| event\.ctrlKey/.test(read)) eager.push(`${file}: ${read.split("\n").at(-1)!.trim()}`);
    }
  }
  expect(eager).toEqual([]);
});
