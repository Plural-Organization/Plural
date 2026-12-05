import { expect, test } from "vitest";
import { searchEntries } from "../src/lib/search.ts";

const entry = (group: string, label: string, hint?: string) => ({ group, label, hint });

test("every typed word is found in the name or the place, group by group in the order given", () => {
  const entries = [entry("Sessions", "Tidy the logs", "demo"), entry("Sessions", "Fix login", "web"), entry("Channels", "demo")];
  expect(searchEntries(entries, "  LOGS demo ").map(({ group, items }) => [group, items.map((item) => item.label)])).toEqual([["Sessions", ["Tidy the logs"]]]);
  expect(searchEntries(entries, "demo").map(({ group }) => group)).toEqual(["Sessions", "Channels"]);
  expect(searchEntries(entries, "nope")).toEqual([]);
});

test("a long group is cut short", () => {
  const entries = Array.from({ length: 20 }, (_, index) => entry("Sessions", `s${index}`));
  expect(searchEntries(entries, "")[0]!.items).toHaveLength(8);
});
