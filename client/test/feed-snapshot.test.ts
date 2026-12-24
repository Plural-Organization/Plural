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

describe("an answer the host did not finish", () => {
  const entry = (id: string, kind: "prompt" | "assistant", text: string) => ({ id, kind, author_id: null, text, tool: null, ok: null, output: "", via: null, display: null, attachments: [] });
  const opened = (given: Partial<SessionState>, streaming: Record<string, string> = {}) => {
    const projection = new Projection();
    projection.load({ ...emptyState(), ...given }, {}, []);
    return absorb(emptyFeed(), { type: "session.snapshot", state: projection.state, streaming, typing: [] } as Event, projection).items.filter((item) => item.kind === "notice");
  };
  const asked = entry("p_1", "prompt", "explain it");

  test("is said to be cut when the session is opened again", () => {
    expect(opened({ transcript: [asked] })).toMatchObject([{ code: "cut" }]);
  });

  test("is not said of one that is there, or still being written", () => {
    expect(opened({ transcript: [asked, entry("m_1", "assistant", "done")] })).toEqual([]);
    expect(opened({ transcript: [asked], run: { id: "r_1", prompt_id: "p_1", provenance: {} } as unknown as SessionState["run"] })).toEqual([]);
    expect(opened({ transcript: [asked] }, { m_1: "half" })).toEqual([]);
  });
});
