import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("~/platform", () => ({ clientInfo: () => ({}) }));
vi.mock("~/lib/saved", () => ({ rememberRoom: vi.fn() }));
vi.mock("~/lib/analytics", () => ({ trackCommand: vi.fn() }));

import { emptyFeed, Projection, SessionClient } from "@plural/client";
import { rememberRoom } from "~/lib/saved";
import { attachLive, keepPlaces, lastPrompt, missionCards, setTargets, type Card, type LiveSource } from "~/state/mission";

const card = (room: string, status: Card["status"], lastActivity: number): Card =>
  ({ room, status, lastActivity, kind: "hosted", title: room, place: "", doing: null, people: [], approvals: [], waitingOnHost: 0, questions: [], joins: [], isHost: true, context: null, lastPrompt: null, run: null }) satisfies Card;

describe("keepPlaces", () => {
  it("keeps working cards in place while their activity alternates, and still puts an approval first", () => {
    const places = new Map<string, number>();
    expect(keepPlaces([card("a", "running", 2), card("b", "running", 1)], places).map((item) => item.room)).toEqual(["a", "b"]);
    expect(keepPlaces([card("a", "running", 2), card("b", "running", 3)], places).map((item) => item.room)).toEqual(["a", "b"]);
    expect(keepPlaces([card("a", "running", 4), card("b", "approval", 3)], places).map((item) => item.room)).toEqual(["b", "a"]);
  });

  it("puts a card it has not seen after the others of its status", () => {
    const places = new Map<string, number>();
    keepPlaces([card("a", "idle", 1)], places);
    expect(keepPlaces([card("a", "idle", 1), card("b", "idle", 9)], places).map((item) => item.room)).toEqual(["a", "b"]);
  });
});

describe("mission store", () => {
  afterEach(() => {
    setTargets([]);
    // What is pending ends on the clock it was started with.
    vi.runAllTimers();
    vi.useRealTimers();
  });

  it("shows a named approver the calls they may answer, and a guest how many wait for others", () => {
    vi.useFakeTimers();
    setTargets([{ room: "named", kind: "joined", link: () => null, name: "me", title: "t", place: "", updatedAt: 0 }]);
    const projection = new Projection();
    projection.ready = true;
    projection.meId = "p_me";
    const person = (id: string, role: string) => ({ id, name: id, role, connected: true });
    const approval = (id: string, by: string) => ({ id, provenance: { initiator_id: by }, warnings: [], folder: null, host_only: false });
    projection.state = {
      ...projection.state,
      participants: { p_me: person("p_me", "participant"), p_host: person("p_host", "host") },
      approvers: ["p_me"],
      approvals: { a1: approval("a1", "p_host"), a2: approval("a2", "p_me") },
    } as unknown as typeof projection.state;
    const source = { subscribe: () => () => undefined, snapshot: () => ({ projection, feed: emptyFeed(), connection: "online" }) } as unknown as LiveSource;
    const detach = attachLive("named", source);
    vi.advanceTimersByTime(200);
    expect(missionCards()[0]).toMatchObject({ status: "approval", waitingOnHost: 1, approvals: [{ id: "a1" }] });
    projection.state = { ...projection.state, approvers: [] };
    setTargets([{ room: "named", kind: "joined", link: () => null, name: "me", title: "t", place: "", updatedAt: 0 }]);
    vi.advanceTimersByTime(200);
    expect(missionCards()[0]).toMatchObject({ approvals: [], waitingOnHost: 2 });
    detach();
  });

  it("works the cards out a few times a second however fast a session's events come", () => {
    vi.useFakeTimers();
    setTargets([{ room: "r", kind: "hosted", link: () => null, name: "me", title: "t", place: "", updatedAt: 0 }]);
    let fire = () => undefined as void;
    const source: LiveSource = {
      subscribe: (listener) => {
        fire = listener;
        return () => undefined;
      },
      snapshot: () => ({ projection: null, feed: null, connection: "online" }) as unknown as ReturnType<LiveSource["snapshot"]>,
      send: () => undefined,
      request: async () => undefined,
    };
    attachLive("r", source);
    vi.advanceTimersByTime(200);
    let seen = 0;
    let last = missionCards();
    for (let step = 0; step < 100; step++) {
      fire();
      vi.advanceTimersByTime(10);
      if (missionCards() !== last) {
        seen += 1;
        last = missionCards();
      }
    }
    expect(seen).toBeGreaterThan(0);
    expect(seen).toBeLessThanOrEqual(7);
  });

  it("keeps the pass a host renews for a joined session nobody opened, and tries again with the newest", async () => {
    vi.useFakeTimers();
    const used: (string | null)[] = [];
    vi.spyOn(SessionClient.prototype, "events").mockImplementation(async function* (this: SessionClient) {
      yield* [] as never[];
      used.push(this["token"]);
      this["options"].onWelcome?.({ room: "r_2", token: "renewed", key: null });
      throw new Error("refused");
    });
    let pass = "first";
    const link = () => ({ url: "wss://relay.example/r_2", room: "r_2", invite: null, token: pass, join: null, key: null });
    setTargets([{ room: "r_2", kind: "joined", link, name: "Alia", title: "t", place: "", updatedAt: 0 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(rememberRoom).toHaveBeenCalledExactlyOnceWith({ room: "r_2", url: "wss://relay.example/r_2", key: null }, "renewed", "Alia");
    pass = "renewed";
    await vi.advanceTimersByTimeAsync(5_000);
    expect(used).toEqual(["first", "renewed"]);
    vi.restoreAllMocks();
  });
});

it("the last prompt on a card is what somebody asked, in the words the chat shows", () => {
  const asked = { kind: "prompt" as const, text: "fix the build", via: null, display: null };
  const skill = { kind: "prompt" as const, text: "<skill>all of it</skill>", via: "skill:review", display: "/review the diff" };
  const ended = { kind: "prompt" as const, text: '<ended id="bg_1" exit="0">', via: "job", display: "npm run dev" };
  expect(lastPrompt([asked, ended])).toBe("fix the build");
  expect(lastPrompt([asked, skill, ended])).toBe("/review the diff");
  expect(lastPrompt([ended])).toBeNull();
});
