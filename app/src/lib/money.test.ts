import { expect, it, vi } from "vitest";
import { typedMoney } from "./money";

vi.mock("~/i18n", () => ({ lang: () => "en" }));

it("reads an amount as people write it", () => {
  const typed = { "20": 20, "$1,000": 1000, "1 000": 1000, "2.5": 2.5, "2,5": 2.5, "0,75": 0.75, "1.000,50": 1000.5, "1,000.50": 1000.5, "$ 12,345,678": 12345678, "": null, "0": null, "-3": null, much: null };
  for (const [text, dollars] of Object.entries(typed)) expect(typedMoney(text), text).toBe(dollars);
});
