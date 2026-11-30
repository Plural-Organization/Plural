// @vitest-environment node
import type { Event } from "@plural/client";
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

const host = { initiator_id: "p_host", initiator_role: "host", origin: "direct" } as const;

function accepted(provenance: { initiator_id: string; initiator_role: "host" | "participant" | "viewer"; origin: "direct" | "proposal" }): Event {
  return { type: "prompt.accepted", prompt_id: "pm_1", author_id: provenance.initiator_id, text: "the secret plan", delivery: "now", attachments: [], client_request_id: null, display: null, via: null, provenance };
}

function started(run: string): Event {
  return { type: "run.started", run_id: run, prompt_id: "pm_1", provenance: host };
}

function ended(run: string, reason: "stop" | "aborted" | "error" | "limit" = "stop"): Event {
  return { type: "run.ended", run_id: run, reason, error: null, usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0 } };
}

test("the agent's first finished reply is counted once per room, without what it said", async () => {
  const { trackRoomEvent } = await load("plrl.host");
  // A run already going when the page opened, then one that failed, then two that finished.
  trackRoomEvent("r_1", ended("run_0"), "host", 1);
  trackRoomEvent("r_1", started("run_1"), "host", 1);
  trackRoomEvent("r_1", ended("run_1", "error"), "host", 1);
  trackRoomEvent("r_1", started("run_2"), "host", 2);
  trackRoomEvent("r_1", { type: "message.ended", message_id: "m_1", run_id: "run_2", text: "the secret answer", thinking: "" }, "host", 2);
  trackRoomEvent("r_1", ended("run_2"), "host", 2);
  trackRoomEvent("r_1", started("run_3"), "host", 2);
  trackRoomEvent("r_1", ended("run_3"), "host", 2);
  // Another room counts on its own.
  trackRoomEvent("r_2", started("run_9"), "participant", 3);
  trackRoomEvent("r_2", ended("run_9"), "participant", 3);
  expect(posthog.capture.mock.calls).toEqual([
    ["agent_replied", { role: "host", people: 2 }],
    ["agent_replied", { role: "participant", people: 3 }],
  ]);
});

test("the first prompt from someone other than the host is counted once per room, without who or what", async () => {
  const { trackRoomEvent } = await load("plrl.host");
  trackRoomEvent("r_1", accepted(host), "host", 2);
  trackRoomEvent("r_1", accepted({ initiator_id: "p_guest", initiator_role: "participant", origin: "direct" }), "host", 2);
  trackRoomEvent("r_1", accepted({ initiator_id: "p_other", initiator_role: "participant", origin: "direct" }), "host", 3);
  trackRoomEvent("r_2", accepted({ initiator_id: "p_viewer", initiator_role: "viewer", origin: "proposal" }), "participant", 3);
  expect(posthog.capture.mock.calls).toEqual([
    ["guest_prompted", { people: 2 }],
    ["guest_prompted", { people: 3 }],
  ]);
  expect(JSON.stringify(posthog.capture.mock.calls)).not.toMatch(/p_|r_|secret/);
});

test("the landing's utm tags reach app_opened, and nothing else from the address does", async () => {
  const { campaignOf, track } = await load("plrl.host");
  const campaign = campaignOf({ search: "?utm_source=landing&utm_medium=hero&utm_campaign=launch-2026&join=SECRET&utm_term=x" });
  expect(campaign).toEqual({ utm_source: "landing", utm_medium: "hero", utm_campaign: "launch-2026" });
  expect(campaignOf({ search: "?utm_source=https://evil.test/?token=SECRET" })).toEqual({});
  expect(campaignOf({ search: "" })).toEqual({});
  track("app_opened", { entry: "direct", ...campaign });
  expect(posthog.capture.mock.calls).toEqual([["app_opened", { entry: "direct", utm_source: "landing", utm_medium: "hero", utm_campaign: "launch-2026" }]]);
});

test("the scrub keeps utm tags while the address loses its query", async () => {
  const { scrub } = await load("plrl.host");
  const sent = scrub({ uuid: "1", event: "app_opened", properties: { $current_url: "https://plrl.host/app?utm_source=landing", utm_source: "landing", utm_campaign: "launch" } } as CaptureResult);
  expect(sent?.properties).toEqual({ $current_url: "https://plrl.host/app", utm_source: "landing", utm_campaign: "launch" });
});
