import { describe, expect, it } from "vitest";
import type { Command, HubInboxItem } from "@plural/client";
import { startItem, unseenCount, waitingItems } from "../src/state/inbox";

const item = (id: string, state: HubInboxItem["state"], more: Partial<HubInboxItem> = {}): HubInboxItem => ({
  id, organization_id: "org_1", from_account: "a_col", from_room: null, to_account: "a_me", to_room: null,
  kind: "task", text: "check the notes", attachments: [], state, snoozed_until: null, result: null,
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

  it("accepts on the hub before the room gets the prompt, and not twice", async () => {
    const done: (string | Command)[] = [];
    const accept = async () => void done.push("accept");
    const send = async (command: Command) => void done.push(command);
    await startItem(item("itm_1", "seen"), "Aigerim", "follow_up", accept, send);
    expect(done).toEqual(["accept", { type: "inbox.start", item_id: "itm_1", from_account: "a_col", from_name: "Aigerim", text: "check the notes", delivery: "follow_up" }]);
    done.length = 0;
    await startItem(item("itm_1", "accepted"), "Aigerim", "steer", accept, send);
    expect(done).toHaveLength(1);
  });

  it("gives the room nothing when the hub refuses", async () => {
    const sent: Command[] = [];
    const refused = async () => Promise.reject(new Error("withdrawn"));
    await expect(startItem(item("itm_1", "new"), "A", "follow_up", refused, async (command) => void sent.push(command))).rejects.toThrow("withdrawn");
    expect(sent).toEqual([]);
  });
});
