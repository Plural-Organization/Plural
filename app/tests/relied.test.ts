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

test("a heading that names the section that matched is still the page", () => {
  const output = ["## Incident runbook · page ctx_3 · channel · section Roles > Scribe", "Keeps the timeline."].join("\n");
  expect(reliedOn(output)).toEqual([{ id: "ctx_3", title: "Incident runbook", scope: "channel" }]);
});

test("names the connected services a search found things in, with how many", async () => {
  const { foundIn } = await import("../src/components/chat/Timeline");
  const output = [
    "## Deploy · page ctx_1 · channel",
    "lines",
    "",
    "## PLAT-1 Rotate keys · jira connector · https://jira.example/1",
    "why",
    "",
    "## Freeze · github connector",
    "",
    "## PLAT-2 · jira connector · https://jira.example/2",
    "",
    "(1 connected service(s) did not answer the search in time: conn_slack. What they hold was not searched.)",
  ].join("\n");
  expect(foundIn(output)).toEqual([
    { connector: "jira", count: 2 },
    { connector: "github", count: 1 },
  ]);
  // A page is not a service, and a search of pages alone names none.
  expect(foundIn("## Deploy · page ctx_1 · channel\nlines")).toEqual([]);
});
