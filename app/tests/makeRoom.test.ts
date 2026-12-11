// A start never ends a running session behind the person's back.
import { beforeEach, expect, test, vi } from "vitest";
import type { Hosted } from "~/platform";

const stopCall = vi.fn(async (_room: string) => undefined);
vi.mock("~/platform", () => ({ daemon: () => ({ stopRoom: stopCall }) }));
const { MAX_ROOMS, roomsToEnd, startMakingRoom, touch } = await import("../src/state/rooms");

const room = (id: string, external = false): Hosted => ({ room: id, folder: "/app", hostLink: "h", guestLink: "g", relayLink: null, note: null, external });
const full = Array.from({ length: MAX_ROOMS }, (_, at) => room(`r_${at}`));
const made = room("r_new");

beforeEach(() => stopCall.mockClear());

test("with room to spare nothing is asked and nothing ends; a terminal's rooms take no place", async () => {
  const ask = vi.fn(async () => true);
  expect(await startMakingRoom([...full.slice(1), room("r_term", true)], null, ask, async () => made)).toBe(made);
  expect(ask).not.toHaveBeenCalled();
  expect(stopCall).not.toHaveBeenCalled();
});

test("when full, a start the person does not agree to ends nothing and starts nothing", async () => {
  const begin = vi.fn(async () => made);
  const ask = vi.fn(async () => false);
  expect(await startMakingRoom(full, null, ask, begin)).toBeNull();
  expect(ask).toHaveBeenCalledWith([expect.objectContaining({ room: "r_0" })]);
  expect(begin).not.toHaveBeenCalled();
  expect(stopCall).not.toHaveBeenCalled();
});

test("after a yes the agreed session ends before the new one starts", async () => {
  const order: string[] = [];
  stopCall.mockImplementationOnce(async (id) => void order.push(id));
  expect(await startMakingRoom(full, null, async () => true, async () => (order.push("start"), made))).toBe(made);
  expect(order).toEqual(["r_0", "start"]);
});

test("a session already gone still lets the new room start", async () => {
  stopCall.mockImplementationOnce(async () => Promise.reject(new Error("no such room")));
  expect(await startMakingRoom(full, null, async () => true, async () => made)).toBe(made);
});

test("the one looked at longest ago ends, never the one to keep or a terminal's", () => {
  touch("r_0");
  expect(roomsToEnd([room("r_term", true), ...full], "r_1").map((item) => item.room)).toEqual(["r_2"]);
});
