// @vitest-environment node
import type { CaptureResult } from "posthog-js";
import { expect, test, vi } from "vitest";

const posthog = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn() }));
vi.mock("posthog-js", () => ({ default: posthog }));

async function load(hostname: string, privacy: Partial<{ doNotTrack: string; globalPrivacyControl: boolean }> = {}) {
  vi.resetModules();
  posthog.init.mockClear();
  posthog.capture.mockClear();
  vi.stubGlobal("window", { location: { hostname } });
  vi.stubGlobal("navigator", privacy);
  const analytics = await import("./analytics");
  analytics.startAnalytics();
  return analytics;
}

test.each([
  ["localhost", {}],
  ["plural.example.com", {}],
  ["plrl.host", { doNotTrack: "1" }],
  ["plrl.host", { globalPrivacyControl: true }],
])("nothing is sent from %s with %o", async (hostname, privacy) => {
  const { track } = await load(hostname, privacy);
  track("team_created");
  expect(posthog.init).not.toHaveBeenCalled();
  expect(posthog.capture).not.toHaveBeenCalled();
});

test("a command is counted by its kind, without what it says", async () => {
  const { trackCommand } = await load("plrl.host");
  trackCommand({ type: "prompt.submit", text: "the secret plan", delivery: "now" }, "host", 2);
  trackCommand({ type: "preview.set", port: null }, "host", 2);
  expect(posthog.capture.mock.calls).toEqual([["prompt_sent", { role: "host", people: 2 }]]);
});

test("addresses lose their query and fragment", async () => {
  const { scrub } = await load("plrl.host");
  const sent = scrub({
    uuid: "1",
    event: "$pageview",
    properties: { $current_url: "https://plrl.host/app?join=SECRET", $referrer: "https://plrl.host/app#SECRET", relay: "wss://relay.test/r_1?token=SECRET", $browser: "Chrome" },
    $set_once: { $initial_current_url: "https://plrl.host/app?device=SECRET" },
  } as CaptureResult);
  expect(JSON.stringify(sent)).not.toContain("SECRET");
  expect(sent?.properties.$browser).toBe("Chrome");
});
