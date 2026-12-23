import { describe, expect, test } from "vitest";
import { absorb, emptyFeed, emptyState, Projection } from "../src";
import type { Event, SessionState } from "../src";

const said = (id: string, text: string) => ({ id, author_id: "p_alia", text, to: null, mentions: [], agent_sees: false, ts: "2026-11-29T00:00:00Z" });

describe("a second snapshot", () => {
  test("builds the conversation again, so nothing the new host does not have stays", () => {
    const projection = new Projection();
    const load = (feed: ReturnType<typeof emptyFeed>, chat: SessionState["chat"]) => {
      projection.load({ ...emptyState(), chat }, {}, []);
      return absorb(feed, { type: "session.snapshot", state: projection.state, streaming: {}, typing: [] } as Event, projection);
    };
    const first = load(emptyFeed(), [said("c_1", "kept"), said("c_2", "said after the pack")]);
    const second = load(first, [said("c_1", "kept")]);
    const shown = JSON.stringify(second.items);
    expect(shown).toContain("kept");
    expect(shown).not.toContain("said after the pack");
    expect(second.items).toHaveLength(1);
  });
});

test("after a break an answer in progress is shown as the host has it, and goes on from there", () => {
  const projection = new Projection();
  const hear = (feed: ReturnType<typeof emptyFeed>, event: object) => absorb(feed, event as Event, projection);
  let feed = hear(emptyFeed(), { type: "message.started", run_id: "r", message_id: "m_1" });
  feed = hear(feed, { type: "message.delta", message_id: "m_1", text: "first drain, ", thinking: false });
  feed = hear(feed, { type: "session.live", streaming: { m_1: "first drain, then back up, " }, typing: [] });
  feed = hear(feed, { type: "message.delta", message_id: "m_1", text: "and migrate.", thinking: false });
  expect(feed.items).toMatchObject([{ id: "m_1", text: "first drain, then back up, and migrate.", streaming: true }]);
});
