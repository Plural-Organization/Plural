import { describe, expect, it } from "vitest";
import type { SharedRoom } from "@plural/client";
import { roomState } from "../src/lib/roomState";
import type { Card } from "../src/state/mission";

const room = (status: SharedRoom["status"], updated = "2026-12-14T10:00:00Z"): SharedRoom => ({
  activity: null,
  allowed: [],
  channel_id: "c",
  created_at: "2026-12-14T09:00:00Z",
  entry: "allowed",
  host_machine: "m",
  id: "r",
  owner_account_id: "a",
  people: 1,
  repo: null,
  status,
  title: "Room",
  updated_at: updated,
  url: null,
  visibility: "open",
});

const card = (over: Partial<Card>): Card => ({
  room: "r",
  kind: "joined",
  title: "Room",
  place: "",
  status: "idle",
  doing: null,
  people: [],
  approvals: [],
  waitingOnHost: 0,
  questions: [],
  joins: [],
  isHost: false,
  lastActivity: 0,
  context: null,
  askedBy: null,
  lastPrompt: null,
  ...over,
});

const at = (iso: string) => Date.parse(iso);

describe("roomState", () => {
  it("waits for this person only when the card holds something they can answer", () => {
    expect(roomState(room("waiting"), undefined, undefined)).toBe("running");
    expect(roomState(room("waiting"), card({ status: "running", waitingOnHost: 1 }), undefined)).toBe("running");
    expect(roomState(room("idle"), card({ status: "question", questions: [{} as Card["questions"][number]] }), undefined)).toBe("waiting");
  });

  it("believes a connected card over the hub, and the hub when the card is not connected", () => {
    expect(roomState(room("running"), card({ status: "idle" }), at("2026-12-14T11:00:00Z"))).toBe("idle");
    expect(roomState(room("running"), card({ status: "offline" }), undefined)).toBe("running");
    expect(roomState(room("offline"), undefined, undefined)).toBe("offline");
    expect(roomState(undefined, card({ status: "offline" }), undefined)).toBe("offline");
  });

  it("is finished and unseen only when it changed after it was last seen", () => {
    expect(roomState(room("idle", "2026-12-14T10:00:00Z"), undefined, at("2026-12-14T09:30:00Z"))).toBe("done");
    expect(roomState(room("idle", "2026-12-14T10:00:00Z"), undefined, at("2026-12-14T10:30:00Z"))).toBe("idle");
    expect(roomState(room("idle"), undefined, undefined)).toBe("idle");
  });
});
