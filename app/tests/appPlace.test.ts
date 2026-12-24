import { expect, test } from "vitest";
import type { AppAsked } from "@plural/client";
import { isFresh, isOutside, tabOf } from "../src/lib/appPlace.ts";

const ask = { type: "app.asked", place: "review", target: null, organization: null } as AppAsked;

test("each place is a tab of the session, outside it, or opened in a way of its own", () => {
  const places: Record<AppAsked["place"], "tab" | "outside" | "own"> = { terminal: "tab", preview: "tab", board: "tab", changes: "tab", trace: "tab", people: "tab", connectors: "tab", skills: "tab", rules: "tab", chapters: "own", review: "own", invite: "own", file: "own", task: "outside", tasks: "outside", team_file: "outside", team_files: "outside", context: "outside", chat: "outside", inbox: "outside", settings: "outside" };
  for (const [place, how] of Object.entries(places)) expect([place, isOutside(place) ? "outside" : tabOf(place as AppAsked["place"]) !== null ? "tab" : "own"]).toEqual([place, how]);
});

test("an old request opens nothing, and one that waited for the run counts from its end", () => {
  const opening = { ask, at: 1_000_000 };
  expect(isFresh(opening, 1_060_000)).toBe(true);
  expect(isFresh(opening, 1_200_000)).toBe(false);
  expect(isFresh(opening, 1_200_000, 1_150_000)).toBe(true);
});
