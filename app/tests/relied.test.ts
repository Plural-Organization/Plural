// Which of the team's pages a context tool's answer named, for the room's "relied on" line.
import { expect, test, vi } from "vitest";

vi.mock("~/i18n", () => ({ t: (text: string) => text }));
import { reliedOn } from "../src/components/chat/Timeline";

test("names each page once, with its scope", () => {
  const output = ["## 🔑 Token refresh · page ctx_1 · channel", "Refresh early.", "", "## Company · page ctx_2 · organization", "We build Plural.", "## 🔑 Token refresh · page ctx_1 · channel"].join("\n");
  expect(reliedOn(output)).toEqual([
    { id: "ctx_1", title: "🔑 Token refresh", scope: "channel" },
    { id: "ctx_2", title: "Company", scope: "organization" },
  ]);
  expect(reliedOn("No page of the organization's context matches 'x'.")).toEqual([]);
});
