import { afterEach, describe, expect, test, vi } from "vitest";
import { BrowserAnalytics, browserAnalyticsAllowed, browserEntry, campaignOf } from "../src/shell/browserAnalytics.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    value: (key: string) => values.get(key),
  };
}

function analytics(options: { hostname?: string; search?: string; account?: string | null } = {}) {
  const search = options.search ?? "";
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
  const storage = memoryStorage();
  const tracker = new BrowserAnalytics({
    location: { hostname: options.hostname ?? "plrl.host", href: `https://${options.hostname ?? "plrl.host"}/${search}`, search },
    navigator: { doNotTrack: "0" },
    storage,
    account: async () => (options.account ? { id: options.account, email: "person@example.com", name: "Person", machines: [] } : null),
    fetcher,
    uuid: () => "install-1",
    now: () => new Date("2026-12-03T12:00:00Z"),
    endpoint: "https://events.example",
    version: "0.2.30",
  });
  return { tracker, fetcher, storage };
}

afterEach(() => vi.restoreAllMocks());

test("the address is reduced to a fixed entry kind", () => {
  expect(browserEntry({ href: "https://plrl.host/", search: "" })).toBe("direct");
  expect(browserEntry({ href: "https://plrl.host/?join=secret", search: "?join=secret" })).toBe("room_link");
  expect(browserEntry({ href: "https://plrl.host/#join=secret", search: "" })).toBe("room_link");
  expect(browserEntry({ href: "https://plrl.host/?team=secret", search: "?team=secret" })).toBe("team_invite");
  expect(browserEntry({ href: "https://plrl.host/app/", search: "" }, true)).toBe("team_invite");
  expect(browserEntry({ href: "https://plrl.host/?device=secret", search: "?device=secret" })).toBe("device_link");
});

test("the landing link's utm tags are kept, anything else is left out", async () => {
  expect(campaignOf({ search: "?utm_source=x&utm_medium=social&utm_campaign=launch-week&join=secret" })).toEqual({ utm_source: "x", utm_medium: "social", utm_campaign: "launch-week" });
  expect(campaignOf({ search: "?utm_source=a%20b&utm_campaign=" + "x".repeat(65) })).toEqual({});
  const { tracker, fetcher } = analytics({ search: "?utm_source=hn&join=secret" });
  tracker.setConsent(true);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  const body = JSON.parse(String((fetcher.mock.calls[0]![1] as RequestInit).body)) as { batch: Array<{ properties: Record<string, unknown> }> };
  expect(body.batch[0]!.properties).toMatchObject({ entry: "room_link", utm_source: "hn" });
  expect(JSON.stringify(body)).not.toContain("secret");
});

test("only the production site without a privacy signal may send", () => {
  expect(browserAnalyticsAllowed("plrl.host", { doNotTrack: "0" })).toBe(true);
  expect(browserAnalyticsAllowed("localhost", { doNotTrack: "0" })).toBe(false);
  expect(browserAnalyticsAllowed("plrl.host", { doNotTrack: "1" })).toBe(false);
  expect(browserAnalyticsAllowed("plrl.host", { doNotTrack: "0", globalPrivacyControl: true })).toBe(false);
});

test("events wait for consent, use the account id, and pass only the allowlist", async () => {
  const { tracker, fetcher } = analytics({ search: "?join=secret", account: "account-1" });
  tracker.track("sign_in_started");
  expect(fetcher).not.toHaveBeenCalled();
  expect(tracker.track("prompt_sent", { role: "host", people: 2, text: "secret" })).toBe(false);

  tracker.setConsent(true);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  const bodies = fetcher.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)) as { batch: Array<{ event: string; distinct_id: string; properties: Record<string, unknown> }> });
  expect(bodies.map((body) => body.batch[0]!.event)).toEqual(["app_opened", "sign_in_started"]);
  expect(bodies[0]!.batch[0]).toMatchObject({ distinct_id: "account-1", properties: { entry: "room_link", platform: "browser" } });
  expect(JSON.stringify(bodies)).not.toContain("secret");
});

test("denial persists and an inactive build never sends", async () => {
  const { tracker, fetcher, storage } = analytics({ hostname: "localhost" });
  tracker.setConsent(false);
  tracker.track("sign_in_started");
  await Promise.resolve();
  expect(fetcher).not.toHaveBeenCalled();
  expect(JSON.parse(storage.value("plural.analytics")!).consent).toBe("denied");
  expect(tracker.status()).toEqual({ consent: "denied", outdated: false, active: false, heardFrom: null });
});

test("a yes to an earlier notice covers only what that one asked about", async () => {
  const { tracker, fetcher, storage } = analytics();
  storage.setItem("plural.analytics", JSON.stringify({ installId: "i", consent: "granted", firstRunSent: true }));
  const again = new BrowserAnalytics({ location: { hostname: "plrl.host", href: "https://plrl.host/", search: "" }, navigator: { doNotTrack: "0" }, storage, account: async () => null, fetcher, version: "0.2.30", endpoint: "https://events.example" });
  void tracker;
  expect(again.status()).toMatchObject({ consent: "granted", outdated: true });
  const run = { result: "stop", model_family: "claude", people: 1, seconds: 12 };
  again.track("agent_run_ended", run);
  again.track("app_active");
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  again.setConsent(true);
  expect(again.status().outdated).toBe(false);
  again.track("agent_run_ended", run);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  const names = fetcher.mock.calls.map((call) => (JSON.parse(String((call[1] as RequestInit).body)) as { batch: { event: string }[] }).batch[0]!.event);
  expect(names).toEqual(["app_opened", "app_active", "agent_run_ended"]);
});

describe("first run", () => {
  test("is sent once with the optional acquisition answer", async () => {
    const { tracker, fetcher } = analytics();
    tracker.setHeardFrom("github");
    tracker.setConsent(true);
    tracker.firstRun();
    tracker.firstRun();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    const last = JSON.parse(String((fetcher.mock.calls[1]![1] as RequestInit).body)) as { batch: Array<{ event: string; properties: Record<string, unknown> }> };
    expect(last.batch[0]).toMatchObject({ event: "app_first_run", properties: { platform: "browser", heard_from: "github" } });
  });
});

test("the browser's own fetch is called the way a browser accepts", async () => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", function (this: unknown, url: string) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    sent.push(url);
    return Promise.resolve(new Response(null, { status: 200 }));
  });
  try {
    const tracker = new BrowserAnalytics({
      location: { hostname: "plrl.host", href: "https://plrl.host/", search: "" },
      navigator: { doNotTrack: "0" },
      storage: memoryStorage(),
      account: async () => null,
      endpoint: "https://events.example",
      version: "0.2.30",
    });
    tracker.setConsent(true);
    await vi.waitFor(() => expect(sent).toEqual(["https://events.example/batch/"]));
  } finally {
    vi.unstubAllGlobals();
  }
});
