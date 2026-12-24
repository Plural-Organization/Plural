import { describe, expect, it } from "vitest";
import type { Command, HubInboxItem, TeamTask } from "@plural/client";
import { arrivals, isAnswer, newOffers, newReviews, startCommand, startItem, unseenCount, waitingItems, waitingOn } from "../src/state/inbox";

const item = (id: string, state: HubInboxItem["state"], more: Partial<HubInboxItem> = {}): HubInboxItem => ({
  id, organization_id: "org_1", from_account: "a_col", from_room: null, to_account: "a_me", to_room: null,
  kind: "task", text: "check the notes", attachments: [], state, snoozed_until: null, result: null, reply_to: null,
  created_at: "2026-12-06T00:00:00Z", updated_at: "2026-12-06T00:00:00Z", ...more,
});
const now = Date.parse("2026-12-07T00:00:00Z");

describe("the inbox", () => {
  it("keeps what is still to be dealt with, newest first, and counts what was not seen", () => {
    const items = [
      item("old", "new"),
      item("newer", "seen", { created_at: "2026-12-06T05:00:00Z" }),
      item("working", "accepted"),
      item("later", "snoozed", { snoozed_until: "2026-12-08T00:00:00Z" }),
      item("due", "snoozed", { snoozed_until: "2026-12-06T12:00:00Z" }),
      item("answered", "answered"),
      item("gone", "withdrawn"),
    ];
    expect(waitingItems(items, now).map((found) => found.id)).toEqual(["newer", "old", "working", "due"]);
    expect(unseenCount(items, now)).toBe(2);
  });

  it("announces what came since the last look, and a reminder whose time came", () => {
    const first = arrivals(null, [item("waiting", "new")], now);
    expect(first.fresh).toEqual([]);
    const later = item("later", "snoozed", { snoozed_until: "2026-12-07T01:00:00Z" });
    const second = arrivals(first.ids, [item("waiting", "new"), item("came", "new"), later], now);
    expect(second.fresh.map((found) => found.id)).toEqual(["came"]);
    const third = arrivals(second.ids, [item("waiting", "seen"), item("came", "new"), later], Date.parse("2026-12-07T02:00:00Z"));
    expect(third.fresh.map((found) => found.id)).toEqual(["later"]);
  });

  it("announces a task offered since the last look, but not one a person offered to themselves", () => {
    const task = (id: string, offered_by = "a_col") => ({ id, offered_by, offered_to: "a_me" }) as TeamTask;
    expect(newOffers(null, [task("waiting")])).toEqual([]);
    expect(newOffers(new Set(["waiting"]), [task("waiting"), task("came"), task("mine", "a_me")]).map((found) => found.id)).toEqual(["came"]);
    expect(newReviews(null, [task("waiting")])).toEqual([]);
    expect(newReviews(new Set(["waiting"]), [task("waiting"), task("came")]).map((found) => found.id)).toEqual(["came"]);
  });

  it("accepts on the hub before the room gets the prompt, and not twice", async () => {
    const done: (string | Command)[] = [];
    const accept = async () => void done.push("accept");
    const send = async (command: Command) => void done.push(command);
    await startItem(item("itm_1", "seen"), "Aigerim", "follow_up", accept, send);
    expect(done).toEqual(["accept", { type: "inbox.start", item_id: "itm_1", from_account: "a_col", from_name: "Aigerim", text: "check the notes", delivery: "follow_up", attachments: [], mode: "work", kind: "task" }]);
    done.length = 0;
    await startItem(item("itm_1", "accepted"), "Aigerim", "steer", accept, send);
    expect(done).toHaveLength(1);
  });

  it("tells the host a draft is for a handoff, so it writes the state of the work and not a reply", () => {
    const draft = startCommand(item("itm_2", "seen", { kind: "handoff" }), "Aigerim", "follow_up", "draft");
    expect(draft).toMatchObject({ mode: "draft", kind: "handoff" });
    expect(draft.client_request_id).toMatch(/^draft-itm_2-/);
  });

  it("follows what was sent until someone resolves it, and knows an answer from a note", () => {
    const sent = [item("open", "new"), item("working", "accepted", { created_at: "2026-12-06T09:00:00Z" }), item("answered", "answered"), item("gone", "withdrawn")];
    expect(waitingOn(sent).map((found) => found.id)).toEqual(["working", "open"]);
    expect(isAnswer(item("a", "new", { kind: "message", reply_to: "itm_1" }))).toBe(true);
    expect(isAnswer(item("b", "new", { kind: "message" }))).toBe(false);
  });

  it("gives the room nothing when the hub refuses", async () => {
    const sent: Command[] = [];
    const refused = async () => Promise.reject(new Error("withdrawn"));
    await expect(startItem(item("itm_1", "new"), "A", "follow_up", refused, async (command) => void sent.push(command))).rejects.toThrow("withdrawn");
    expect(sent).toEqual([]);
  });
});
