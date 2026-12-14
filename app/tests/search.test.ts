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

test("@ narrows to whose it is and # to its channel, with plain words as before", () => {
  const entries = [
    { group: "Rooms", label: "Search indexes", person: "Tamirlan Kustanayev", channel: "backend" },
    { group: "Rooms", label: "Covers", person: "Daniyar", channel: "ai-slopping" },
    { group: "Channels", label: "backend", channel: "backend" },
    { group: "Sessions", label: "Search notes" },
  ];
  const labels = (query: string) => searchEntries(entries, query).flatMap(({ items }) => items.map((item) => item.label));
  expect(labels("@kust")).toEqual(["Search indexes"]);
  expect(labels("#back")).toEqual(["Search indexes", "backend"]);
  expect(labels("@tam #ai")).toEqual([]);
  expect(labels("search")).toEqual(["Search indexes", "Search notes"]);
  expect(labels("tamirlan")).toEqual(["Search indexes"]);
  expect(labels("@")).toHaveLength(4);
});
