import { describe, expect, it } from "vitest";
import { arrowKey, move, NOWHERE, placeOf, visit, type Place, type Trail } from "../src/lib/viewHistory";

const at = (session: string | null, more: Partial<Parameters<typeof placeOf>[0]> = {}) => placeOf({ org: "o_1", settings: null, mission: false, chat: null, session, ...more });
const walk = (...places: Place[]) => places.reduce(visit, NOWHERE);
const here = (trail: Trail | null) => trail?.places[trail.at];
const all = () => true;

describe("view history", () => {
  it("reads the shortcut from the character or the key's place", () => {
    const press = (key: string, code: string, more = {}) => arrowKey({ key, code, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...more });
    expect(press("[", "")).toBe(-1);
    expect(press("ъ", "BracketRight")).toBe(1);
    expect(press("[", "BracketLeft", { shiftKey: true })).toBeNull();
    expect(press("[", "BracketLeft", { metaKey: false })).toBeNull();
  });

  it("names what is on top", () => {
    const chat = { channel: "c_1", topic: null };
    expect(at("r_1", { chat }).kind).toBe("chat");
    expect(at("r_1", { chat, mission: true }).kind).toBe("mission");
    expect(at("r_1", { mission: true, settings: "general" }).kind).toBe("settings");
  });

  it("goes back and forward, and a new place drops what was ahead", () => {
    const trail = walk(at(null), at("r_1"), at("r_1"), at("r_2"));
    expect(trail.places).toHaveLength(3);
    const back = move(trail, -1, all)!;
    expect(here(back)).toEqual(at("r_1"));
    expect(here(move(back, 1, all))).toEqual(at("r_2"));
    expect(move(visit(back, at("r_3")), 1, all)).toBeNull();
  });

  it("steps over a session that is gone, and over the place one is on", () => {
    const trail = walk(at("r_1"), at("r_2"), at("r_1"));
    const found = move(trail, -1, (place) => place.kind !== "session" || place.room !== "r_2");
    expect(found).toBeNull();
    expect(here(move(walk(at(null), at("r_2"), at("r_1")), -1, (place) => place.kind !== "session" || place.room !== "r_2"))).toEqual(at(null));
  });
});
