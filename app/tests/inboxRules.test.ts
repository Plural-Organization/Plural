import { describe, expect, it } from "vitest";
import type { Event, HubInboxItem } from "@plural/client";
import { DraftWatch } from "../src/state/inboxDraft";
import { due, markHandled, roomFor, ruleFor, setRule, type InboxRule, type RuleRoom } from "../src/state/inboxRules";
import { startCommand } from "../src/state/inbox";

const item = (id: string, more: Partial<HubInboxItem> = {}): HubInboxItem => ({
  id, organization_id: "org_1", from_account: "a_col", from_room: null, to_account: "a_me", to_room: null,
  kind: "ask", text: "how does the handler work?", attachments: [], state: "new", snoozed_until: null, result: null,
  created_at: "2026-12-07T10:00:00Z", updated_at: "2026-12-07T10:00:00Z", ...more,
});
const queue: InboxRule = { account: "a_col", does: "queue", since: "2026-12-07T09:00:00Z" };
const rooms: RuleRoom[] = [
  { room: "r_busy", idle: false, lastActivity: 30 },
  { room: "r_old", idle: true, lastActivity: 10 },
  { room: "r_new", idle: true, lastActivity: 20 },
];

describe("a rule for a sender", () => {
  it("covers a fresh question and nothing else", () => {
    expect(ruleFor(item("a"), [queue])).toBe(queue);
    // A task or a review always waits for the person, whatever the rule says.
    for (const kind of ["task", "review", "message"] as const) expect(ruleFor(item("a", { kind }), [queue])).toBeNull();
    for (const state of ["seen", "accepted", "snoozed", "answered"] as const) expect(ruleFor(item("a", { state }), [queue])).toBeNull();
    expect(ruleFor(item("a", { created_at: "2026-12-07T08:00:00Z" }), [queue])).toBeNull();
    expect(ruleFor(item("a", { from_account: "a_other" }), [queue])).toBeNull();
  });

  it("uses the session the sender named, else the last worked in, and a draft only one that is not running", () => {
    expect(roomFor(item("a", { to_room: "r_old" }), "queue", rooms)).toBe("r_old");
    expect(roomFor(item("a"), "queue", rooms)).toBe("r_busy");
    expect(roomFor(item("a"), "draft", rooms)).toBe("r_new");
    expect(roomFor(item("a", { to_room: "r_busy" }), "draft", rooms)).toBe("r_new");
    expect(roomFor(item("a"), "draft", [rooms[0]!])).toBeNull();
    expect(roomFor(item("a"), "queue", [])).toBeNull();
  });

  it("is applied once to each item and leaves one with no session alone", () => {
    const items = [item("one"), item("two", { kind: "task" }), item("three")];
    expect(due(items, [queue], rooms, new Set(["three"])).map((found) => [found.item.id, found.room])).toEqual([["one", "r_busy"]]);
    markHandled("one");
    expect(due(items, [queue], rooms, new Set())).toEqual([{ item: items[2], does: "queue", room: "r_busy" }]);
    expect(due(items, [queue], [], new Set())).toEqual([]);
  });

  it("is one per sender, and a new one only covers what comes after it", () => {
    setRule("a_col", "queue", new Date("2026-12-07T09:00:00Z"));
    setRule("a_col", "draft", new Date("2026-12-07T11:00:00Z"));
    const items = [item("before"), item("after", { created_at: "2026-12-07T12:00:00Z" })];
    expect(due(items, [{ account: "a_col", does: "draft", since: "2026-12-07T11:00:00Z" }], rooms, new Set()).map((found) => found.item.id)).toEqual(["after"]);
  });
});

describe("a draft in the room", () => {
  const ev = (event: object) => event as Event;
  const accepted = (id: string, request: string | null) => ev({ type: "prompt.accepted", prompt_id: id, client_request_id: request });

  it("is the last thing the agent said in the run of its own prompt", () => {
    const watch = new DraftWatch("draft-1");
    expect(watch.feed(accepted("pm_other", "x"))).toBeNull();
    expect(watch.feed(accepted("pm_1", "draft-1"))).toBeNull();
    expect(watch.feed(ev({ type: "run.started", run_id: "run_1", prompt_id: "pm_1" }))).toBeNull();
    // Another run's words are not the draft.
    expect(watch.feed(ev({ type: "message.ended", run_id: "run_2", text: "not this" }))).toBeNull();
    expect(watch.feed(ev({ type: "message.ended", run_id: "run_1", text: "Looking at it." }))).toBeNull();
    expect(watch.feed(ev({ type: "message.ended", run_id: "run_1", text: " The handler checks the token first. " }))).toBeNull();
    expect(watch.feed(ev({ type: "run.ended", run_id: "run_1", reason: "stop", error: null }))).toEqual({ text: "The handler checks the token first." });
  });

  it("is no draft when the run did not end well, or said nothing", () => {
    const failed = new DraftWatch("d");
    failed.feed(accepted("pm_1", "d"));
    failed.feed(ev({ type: "run.started", run_id: "run_1", prompt_id: "pm_1" }));
    expect(failed.feed(ev({ type: "run.ended", run_id: "run_1", reason: "error", error: "no key" }))).toEqual({ error: "no key" });
    const silent = new DraftWatch("d");
    silent.feed(accepted("pm_1", "d"));
    silent.feed(ev({ type: "run.started", run_id: "run_1", prompt_id: "pm_1" }));
    expect(silent.feed(ev({ type: "run.ended", run_id: "run_1", reason: "stop", error: null }))).toEqual({ error: "The agent wrote nothing." });
  });

  it("starts with what the sender attached, and a draft asks for its own request id", () => {
    const attached = item("itm_1", { attachments: [{ type: "branch", repo: "plural", branch: "feat/x" }] });
    expect(startCommand(attached, "Aigerim", "follow_up")).toMatchObject({ mode: "work", attachments: attached.attachments });
    expect(startCommand(attached, "Aigerim", "follow_up")).not.toHaveProperty("client_request_id");
    expect(startCommand(attached, "Aigerim", "follow_up", "draft")).toMatchObject({ mode: "draft", client_request_id: expect.stringMatching(/^draft-itm_1-/) });
  });
});

describe("the time of a rule", () => {
  it("is compared as a time, whatever way the hub writes it", () => {
    const rule: InboxRule = { account: "a_col", does: "queue", since: "2026-12-07T10:00:00.500Z" };
    expect(ruleFor(item("a", { created_at: "2026-12-07T10:00:01+00:00" }), [rule])).toBe(rule);
    expect(ruleFor(item("a", { created_at: "2026-12-07T10:00:00.250000Z" }), [rule])).toBeNull();
  });
});
