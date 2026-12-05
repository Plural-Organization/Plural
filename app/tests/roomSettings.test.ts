import { expect, test } from "vitest";
import { BRIEFING_CHOICES, BRIEFING_IDS } from "../src/lib/roomSettings.ts";

test("every way of sharing briefings has words, once, safest first", () => {
  expect(BRIEFING_CHOICES.map((choice) => choice.id)).toEqual(["off", "ask", "team"]);
  expect([...BRIEFING_CHOICES.map((choice) => choice.id)].sort()).toEqual([...BRIEFING_IDS].sort());
});
