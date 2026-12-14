import { describe, expect, it, vi } from "vitest";
vi.mock("~/lib/alert", () => ({ chime: vi.fn() }));
vi.mock("~/state/preferences", () => ({ preferences: () => ({ sounds: true }) }));
import { GAP_MS, QUIET_MS, hear, nothingHeard, type Heard } from "~/state/agentSounds";
import type { Card } from "~/state/mission";

const card = (change: Partial<Card> = {}): Card => ({
  room: "r1",
  kind: "hosted",
  title: "r1",
  place: "",
  status: "idle",
  doing: null,
  people: [],
  approvals: [],
  waitingOnHost: 0,
  questions: [],
  joins: [],
  isHost: true,
  lastActivity: 0,
  context: null,
  askedBy: null,
  lastPrompt: null,
  run: null,
  ...change,
});
const approval = (id: string) => ({ id }) as unknown as Card["approvals"][number];
const running = (mine = true, id = "run1"): Partial<Card> => ({ status: "running", run: { id, mine } });

/** Feeds the cards in turn, a second apart unless `at` says when, and returns what each step played. */
function steps(list: { cards: Card[]; at?: number; watching?: string | null }[]): (string | null)[] {
  let memory: Heard = nothingHeard();
  let now = 100_000;
  return list.map((step) => {
    now = step.at ?? now + 1_000;
    const heard = hear(memory, step.cards, now, step.watching ?? null);
    memory = heard.memory;
    return heard.play;
  });
}

describe("agent sounds", () => {
  it("are silent for what was already there when a session connects", () => {
    expect(steps([{ cards: [card({ status: "connecting" })] }, { cards: [card({ ...running(), approvals: [approval("a1")] })] }])).toEqual([null, null]);
  });

  it("ask once when something new waits for this person", () => {
    expect(steps([{ cards: [card(running())] }, { cards: [card({ ...running(), status: "approval", approvals: [approval("a1")] })] }, { cards: [card({ ...running(), status: "approval", approvals: [approval("a1")] })] }])).toEqual([null, "attention", null]);
  });

  it("chime done when a run ends, and not when it goes offline", () => {
    expect(steps([{ cards: [card(running())] }, { cards: [card()] }])).toEqual([null, "done"]);
    expect(steps([{ cards: [card(running())] }, { cards: [card({ status: "offline" })] }, { cards: [card()] }])).toEqual([null, null, null]);
  });

  it("let a guest hear only the runs they started", () => {
    const guest = { isHost: false, kind: "joined" as const };
    expect(steps([{ cards: [card({ ...guest, ...running(false) })] }, { cards: [card(guest)] }])).toEqual([null, null]);
    expect(steps([{ cards: [card({ ...guest, ...running(true) })] }, { cards: [card(guest)] }])).toEqual([null, "done"]);
  });

  it("keep quiet for a short run this person started and watches", () => {
    expect(steps([{ cards: [card(running())], watching: "r1" }, { cards: [card()], watching: "r1" }])).toEqual([null, null]);
    // Watching another room, or a long run: it plays.
    expect(steps([{ cards: [card(running())], watching: "r2" }, { cards: [card()], watching: "r2" }])).toEqual([null, "done"]);
    expect(steps([{ cards: [card(running())], at: 0, watching: "r1" }, { cards: [card()], at: QUIET_MS + 1, watching: "r1" }])).toEqual([null, "done"]);
  });

  it("make one sound of a burst, and prefer the ask", () => {
    const two = (approvals: string[], run: boolean) => [card({ ...(run ? running() : {}), approvals: approvals.map(approval) }), card({ room: "r2", ...(run ? running() : {}) })];
    expect(steps([{ cards: two([], true), at: 0 }, { cards: two(["a1"], false), at: 1_000 }, { cards: two(["a1", "a2"], false), at: 1_500 }, { cards: two(["a1", "a2", "a3"], false), at: 1_000 + GAP_MS }])).toEqual([null, "attention", null, "attention"]);
  });
});
