// Two tabs of the page keep the same lists: neither writes its own old copy over what the other one changed.
import { afterEach, expect, test, vi } from "vitest";

vi.mock("~/lib/analytics", () => ({ trackSetting: vi.fn(), track: vi.fn() }));
vi.mock("~/platform", () => ({ clientInfo: () => ({}), shell: () => ({ kind: "browser" }) }));
afterEach(() => vi.unstubAllGlobals());

const link = (room: string) => ({ url: `wss://relay.example/${room}`, room, invite: null, token: null, join: null, key: null });

test("what one tab changes is kept when the other one writes", async () => {
  const data = new Map<string, string>();
  const tabs: ((event: { key: string }) => void)[][] = [];
  let writing = 0;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    // As a browser does: every tab but the one that wrote hears of it.
    setItem: (key: string, value: string) => (data.set(key, value), tabs.forEach((heard, at) => at !== writing && heard.forEach((tell) => tell({ key })))),
    removeItem: (key: string) => void data.delete(key),
  });
  vi.stubGlobal("addEventListener", (_: string, listener: (event: { key: string }) => void) => void tabs.at(-1)!.push(listener));
  const open = async () => {
    vi.resetModules();
    tabs.push([]);
    return { ...(await import("../src/state/preferences")), ...(await import("../src/session/lend")), ...(await import("../src/state/roomVisits")), ...(await import("../src/lib/branches")), ...(await import("../src/state/inboxRules")), ...(await import("../src/state/joined")) };
  };
  const all = [await open(), await open()];
  const [first, second] = all as [(typeof all)[0], (typeof all)[0]];
  const inTab = (at: number, act: () => void) => ((writing = at), act());

  inTab(0, () => (first.setPreferences({ notify: "off" }), first.setLending("r_1", { folder: "/a" }), first.visit("r_1"), first.rememberBranch("r_1", { parent: "r_0" } as never), first.setRule("a_1", "draft" as never), first.markHandled("i_1"), first.addJoined(link("r_1"), "Alia")));
  inTab(1, () => (second.setPreferences({ sounds: false }), second.setLending("r_2", { folder: "/b" }), second.visit("r_2"), second.rememberBranch("r_2", { parent: "r_0" } as never), second.setRule("a_2", "draft" as never), second.markHandled("i_2"), second.addJoined(link("r_2"), "Alia")));

  expect(first.joined().map((item) => item.room)).toEqual(["r_2", "r_1"]);
  expect(first.preferences()).toMatchObject({ notify: "off", sounds: false });
  const kept = (key: string) => JSON.parse(data.get(key)!) as unknown;
  expect(kept("plural.desktop.preferences")).toMatchObject({ notify: "off", sounds: false });
  expect(Object.keys(kept("plural.desktop.lending") as object)).toEqual(["r_1", "r_2"]);
  expect((kept("plural.desktop.inbox.rules") as unknown[]).length).toBe(2);
  expect(kept("plural.desktop.inbox.handled")).toEqual(["i_1", "i_2"]);
  expect([...data.values()].filter((value) => value === '["r_2","r_1"]')).toHaveLength(1);
  expect([...data.keys()].some((key) => /branch/.test(key) && Object.keys(kept(key) as object).length === 2)).toBe(true);
});
