// A start never ends a running session behind the person's back, and a failed start ends nothing.
import { beforeEach, expect, test, vi } from "vitest";
import type { Hosted } from "~/platform";

const stopCall = vi.fn(async (_room: string) => undefined);
vi.mock("~/platform", () => ({ daemon: () => ({ stopRoom: stopCall }) }));
const { startMakingRoom } = await import("../src/state/rooms");

const room = (id: string, external = false): Hosted => ({ room: id, folder: "/app", hostLink: "h", guestLink: "g", relayLink: null, note: null, external });
const four = [room("r_1"), room("r_2"), room("r_3"), room("r_4")];
const made = room("r_new");

beforeEach(() => stopCall.mockClear());

test("with four hosted, a start the person does not agree to ends nothing and starts nothing", async () => {
  const begin = vi.fn(async () => made);
  const ask = vi.fn(async () => false);
  expect(await startMakingRoom(four, null, ask, begin)).toBeNull();
  expect(ask).toHaveBeenCalledWith([expect.objectContaining({ room: "r_1" })]);
  expect(begin).not.toHaveBeenCalled();
  expect(stopCall).toHaveBeenCalledTimes(0);
});

test("with room to spare nothing is asked and nothing ends", async () => {
  const ask = vi.fn(async () => true);
  expect(await startMakingRoom(four.slice(0, 3), null, ask, async () => made)).toBe(made);
  expect(ask).not.toHaveBeenCalled();
  expect(stopCall).toHaveBeenCalledTimes(0);
});

test("after a yes the new room starts first, and one that fails leaves the others running", async () => {
  await expect(startMakingRoom(four, null, async () => true, async () => Promise.reject(new Error("no agent")))).rejects.toThrow("no agent");
  expect(stopCall).toHaveBeenCalledTimes(0);
  expect(await startMakingRoom(four, null, async () => true, async () => made)).toBe(made);
  expect(stopCall).toHaveBeenCalledTimes(1);
});

test("with a terminal's room taking the last place, the one agreed session ends before the start", async () => {
  const order: string[] = [];
  stopCall.mockImplementation(async () => void order.push("stop"));
  await startMakingRoom([...four, room("r_term", true)], null, async () => true, async () => (order.push("start"), made));
  stopCall.mockImplementation(async () => undefined);
  expect(order).toEqual(["stop", "start"]);
  expect(stopCall.mock.calls.map(([id]) => id)).not.toContain("r_term");
});

test("a session that already ended while the person decided does not undo the new room", async () => {
  stopCall.mockImplementationOnce(async () => Promise.reject(new Error("no such room")));
  expect(await startMakingRoom(four, null, async () => true, async () => made)).toBe(made);
  expect(stopCall).toHaveBeenCalledTimes(1);
});

test("with the daemon full, a session already gone still lets the new room start", async () => {
  stopCall.mockImplementationOnce(async () => Promise.reject(new Error("no such room")));
  expect(await startMakingRoom([...four, room("r_term", true)], null, async () => true, async () => made)).toBe(made);
});
