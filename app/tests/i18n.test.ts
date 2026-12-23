// Every text the app passes to `t` is there in each language: one left out shows in English.
import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
import { kk } from "../src/i18n/kk.ts";
import { ru } from "../src/i18n/ru.ts";
import { zh } from "../src/i18n/zh.ts";
import { LESSONS } from "../src/lib/lessons.ts";

const src = new URL("../src/", import.meta.url);
const texts = new Set<string>();
for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
  if (!/\.tsx?$/.test(file) || file.includes("i18n/") || file.includes(".test.")) continue;
  for (const [, text] of readFileSync(new URL(file, src), "utf8").matchAll(/\bt\(\s*("(?:[^"\\]|\\.)*")/g)) texts.add(JSON.parse(text!) as string);
}

test.each(Object.entries({ ru, kk, zh }))("%s has every text", (_, dictionary) => {
  expect([...texts].filter((text) => !(text in dictionary))).toEqual([]);
});

test.each(Object.entries({ ru, kk, zh }))("%s has every lesson", (_, dictionary) => {
  const said = LESSONS.flatMap((lesson) => [lesson.title, lesson.note, ...lesson.steps.flatMap((step) => [step.title, step.text, ...(step.wait ?? []).flatMap((wait) => [wait.title, wait.text])])]);
  expect(said.filter((text) => !(text in dictionary))).toEqual([]);
});
