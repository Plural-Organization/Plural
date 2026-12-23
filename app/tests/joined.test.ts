// The rooms this person joined on other computers, and how each is entered again.
import { beforeEach, expect, test, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) });
});

const link = (over: Record<string, unknown> = {}) => ({ url: "wss://relay.example/r_1", room: "r_1", invite: null, token: null, join: null, key: null, ...over });

test("a link somebody opens goes before the pass kept from an earlier visit, until it has let them in", async () => {
  const { rememberRoom } = await import("../src/lib/saved.ts");
  const { addJoined, connectLink, entered, joined } = await import("../src/state/joined.ts");
  addJoined(link({ invite: "to watch" }), "Alia");
  expect(connectLink(joined()[0]!)).toMatchObject({ invite: "to watch", token: null });
  rememberRoom(link(), "old", "Alia");
  entered("r_1");
  expect(connectLink(joined()[0]!)).toEqual(link({ token: "old" }));
  for (const opened of [{ invite: "to write" }, { token: "mine from the phone" }, { join: "code" }]) {
    addJoined(link(opened), "Alia");
    expect(connectLink(joined()[0]!)).toEqual(link({ ...opened, back: "old" }));
  }
  rememberRoom(link(), "new", "Alia");
  entered("r_1");
  expect(connectLink(joined()[0]!)).toEqual(link({ token: "new" }));
  // From the list or a channel no link was opened: the pass is the way in.
  addJoined(link(), "Alia", "ch_1");
  expect(connectLink(joined()[0]!)).toEqual(link({ token: "new" }));
});

test("a session nobody looks at is watched with a pass alone: it spends no invite and rings at no door", async () => {
  vi.doMock("../src/i18n", () => ({ t: (text: string) => text, useLang: () => "en" }));
  vi.doMock("../src/platform", () => ({ clientInfo: () => ({}), shell: () => ({ kind: "desktop" }) }));
  const { rememberRoom } = await import("../src/lib/saved.ts");
  const { addJoined } = await import("../src/state/joined.ts");
  const { watchLink } = await import("../src/state/missionBridge.ts");
  expect(watchLink(addJoined(link({ invite: "first" }), "Alia"))).toBeNull();
  expect(watchLink(addJoined(link({ join: "code" }), "Alia"))).toBeNull();
  rememberRoom(link(), "pass", "Alia");
  for (const opened of [{ invite: "second" }, { join: "code" }]) expect(watchLink(addJoined(link(opened), "Alia"))).toEqual(link({ token: "pass" }));
});
