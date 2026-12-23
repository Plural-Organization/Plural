import { expect, test } from "vitest";
import { replaceBlockedStorage } from "../src/lib/storage";

test("blocked storage is replaced by one in memory, a working one is left alone", () => {
  const working = { getItem: () => "kept" };
  const page = Object.defineProperty({ sessionStorage: working }, "localStorage", {
    configurable: true,
    get: () => {
      throw new Error("Access is denied for this document.");
    },
  }) as unknown as Window;
  replaceBlockedStorage(page);
  expect(page.sessionStorage).toBe(working);
  page.localStorage.setItem("a", "1");
  expect([page.localStorage.getItem("a"), page.localStorage.key(0), page.localStorage.length]).toEqual(["1", "a", 1]);
  page.localStorage.removeItem("a");
  expect(page.localStorage.getItem("a")).toBeNull();
});
