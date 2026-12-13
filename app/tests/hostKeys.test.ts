// A room is known by its host's key for longer than its pass is kept, and a link without a key never clears it.
import { beforeEach, expect, test, vi } from "vitest";

const KEY = "A".repeat(43);
const OTHER = "B".repeat(43);

beforeEach(() => {
  vi.resetModules();
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key) });
});

const link = (room: string, over: Record<string, unknown> = {}) => ({ url: `wss://relay.example/${room}`, room, invite: null, token: null, join: null, key: null as string | null, ...over });

test("the key outlives the eight passes kept", async () => {
  const { knownKey, rememberRoom, savedRooms } = await import("../src/lib/saved.ts");
  rememberRoom(link("first", { key: KEY }), "t", "Alia");
  for (let index = 0; index < 10; index += 1) rememberRoom(link(`r${index}`, { key: OTHER }), "t", "Alia");
  expect(savedRooms().some((room) => room.room === "first")).toBe(false);
  expect(knownKey("first")).toBe(KEY);
});

test("an invite without a key, for a room known by one, still connects by that key", async () => {
  const { rememberRoom } = await import("../src/lib/saved.ts");
  const { addJoined, connectLink, joined } = await import("../src/state/joined.ts");
  addJoined(link("r_1", { invite: "a", key: KEY }), "Alia");
  rememberRoom(link("r_1", { key: KEY }), "t1", "Alia");
  for (let index = 0; index < 10; index += 1) rememberRoom(link(`r${index}`), "t", "Alia");
  addJoined(link("r_1", { invite: "b" }), "Alia");
  expect(joined()[0]?.link.key).toBe(KEY);
  expect(connectLink(joined()[0]!).key).toBe(KEY);
  // The hub's word does not replace it either; only a link with a pass of its own does.
  addJoined(link("r_1", { key: OTHER }), "Alia", "ch_1");
  expect(connectLink(joined()[0]!).key).toBe(KEY);
  addJoined(link("r_1", { invite: "c", key: OTHER }), "Alia");
  expect(connectLink(joined()[0]!).key).toBe(OTHER);
});
