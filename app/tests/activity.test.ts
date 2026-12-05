// What the title bar counts as active: a run, or someone else connected to a session served here.
import { expect, test, vi } from "vitest";
import type { Card } from "../src/state/mission.ts";

// The store reports to analytics and the shell, which want a browser; this rule needs neither.
vi.mock("../src/lib/analytics", () => ({ trackCommand: () => undefined }));
vi.mock("../src/platform", () => ({ clientInfo: () => ({}) }));

const person = (name: string, role: "host" | "participant" | "viewer", connected = true) => ({ id: name, name, role, connected });
const card = (room: string, change: Partial<Card>) => ({ room, kind: "hosted", status: "idle", doing: null, people: [person("me", "host")], approvals: [], questions: [], joins: [], ...change }) as Card;

test("a run or a connected guest makes a session active", async () => {
  const { activeSessions } = await import("../src/state/mission.ts");
  const found = activeSessions([
    card("quiet", {}),
    card("running", { status: "running" }),
    card("watched", { people: [person("me", "host"), person("ann", "viewer"), person("bob", "participant", false)] }),
    card("theirs", { kind: "joined", people: [person("them", "host"), person("me", "participant")] }),
    card("gone", { status: "offline", people: [person("ann", "participant")] }),
  ]);
  expect(found.map(({ card, guests }) => [card.room, guests.map((guest) => guest.name)])).toEqual([
    ["running", []],
    ["watched", ["ann"]],
  ]);
});

test("a knock waits for the person without stopping the count of a run", async () => {
  const { activeSessions, waitingCount } = await import("../src/state/mission.ts");
  const knock = [{ id: "j1", name: "ann", client: "browser", requested_at: "" }];
  const list = [card("knocked", { status: "join", joins: knock }), card("busy", { status: "join", joins: knock, doing: { text: "Writing", thing: "" } })];
  expect(waitingCount(list)).toBe(2);
  expect(activeSessions(list).map(({ card }) => card.room)).toEqual(["busy"]);
});
