// The rooms and the name this browser remembers.
import { beforeEach, expect, test, vi } from "vitest";
import { forgetRoom, linkOf, rememberName, rememberRoom, savedName, savedRooms } from "../src/lib/saved.ts";
import { addJoined, joined } from "../src/state/joined.ts";

const link = (room: string) => ({ url: `wss://relay.example/${room}`, room, invite: null, token: null, join: null, key: null as string | null });

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  });
});

test("the newest room comes first and a room is kept once", () => {
  rememberRoom(link("a"), "t1", "Alia");
  rememberRoom(link("b"), "t2", "Alia");
  rememberRoom(link("a"), "t3", "Alia");
  expect(savedRooms().map((room) => [room.room, room.token])).toEqual([["a", "t3"], ["b", "t2"]]);
});

test("every joined session that is listed keeps its pass", () => {
  for (let index = 0; index < 14; index += 1) {
    addJoined(link(`r${index}`), "Alia");
    rememberRoom(link(`r${index}`), "t", "Alia");
  }
  expect(savedRooms()).toHaveLength(12);
  expect(savedRooms().map((room) => room.room)).toEqual(joined().map((room) => room.room));
});

test("a forgotten room is gone and the link is rebuilt from what was saved", () => {
  rememberRoom(link("a"), "t1", "Alia");
  const [saved] = savedRooms();
  expect(linkOf(saved!)).toEqual({ url: "wss://relay.example/a", room: "a", invite: null, token: "t1", join: null, key: null });
  forgetRoom("a");
  expect(savedRooms()).toEqual([]);
});

test("a broken store is read as empty", () => {
  localStorage.setItem("plural.rooms", "{not json");
  expect(savedRooms()).toEqual([]);
  localStorage.setItem("plural.rooms", JSON.stringify([{ room: 1 }, "x"]));
  expect(savedRooms()).toEqual([]);
});

test("the name is remembered", () => {
  expect(savedName()).toBe("");
  rememberName("Alia");
  expect(savedName()).toBe("Alia");
});
