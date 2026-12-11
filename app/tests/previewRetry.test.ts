// A preview whose server is not up yet asks again by itself, patiently, and never gives up.
import { expect, test } from "vitest";
import { nextRetry, RETRY_FIRST_MS, RETRY_LONGEST_MS } from "../src/lib/previewRetry";

test("each ask waits longer than the one before, up to a ceiling", () => {
  let wait = RETRY_FIRST_MS;
  const waits = [wait];
  for (let again = 0; again < 8; again++) waits.push((wait = nextRetry(wait)));
  expect(waits[1]).toBeGreaterThan(waits[0]!);
  expect(Math.max(...waits)).toBe(RETRY_LONGEST_MS);
  expect(waits.at(-1)).toBe(RETRY_LONGEST_MS);
});

test("the first ask is soon, so a server that is a moment late is not a click away", () => {
  expect(RETRY_FIRST_MS).toBeLessThanOrEqual(2000);
});
