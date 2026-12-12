import { expect, test } from "vitest";
import { hostCode, roomSeal, type Participant, type SessionState } from "../src";

const person = (id: string, change: Partial<Participant> = {}): Participant => ({ id, name: id, role: "participant", connected: true, sealed: true, ...change });
const room = (...people: Participant[]) => ({ participants: Object.fromEntries(people.map((item) => [item.id, item])) }) as unknown as SessionState;
const KEY = "k".repeat(43);

test("a room is sealed only when everyone who is here is, this client too", () => {
  expect(roomSeal(room(person("a"), person("b")), KEY)).toEqual({ sealed: true, open: [] });
  expect(roomSeal(room(person("a"), person("b")), null).sealed).toBe(false);

  const mixed = roomSeal(room(person("a"), person("b", { sealed: false })), KEY);
  expect([mixed.sealed, mixed.open.map((item) => item.id)]).toEqual([false, ["b"]]);
  expect(roomSeal(room(person("a"), person("b", { sealed: false, connected: false })), KEY).sealed).toBe(true);
});

test("a host that does not say who is sealed is not taken to say that everyone is", () => {
  const { sealed: _, ...before } = person("b");
  expect(roomSeal(room(person("a"), before as Participant), KEY).sealed).toBe(false);
});

test("the code of a key is four groups of digits, and another key has another", async () => {
  const code = await hostCode(KEY);
  expect(code).toMatch(/^\d{5} \d{5} \d{5} \d{5}$/);
  expect(await hostCode(KEY)).toBe(code);
  expect(await hostCode("j".repeat(43))).not.toBe(code);
});
