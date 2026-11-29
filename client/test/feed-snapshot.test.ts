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
