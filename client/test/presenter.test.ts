import { expect, test } from "vitest";
import { emptyState, Projection, contextMeter, contextShare, label, ruleLine, status, type Participant } from "../src";

const alia: Participant = { id: "p_alia1111", name: "Alia", role: "participant", connected: true, sealed: false };
const twin: Participant = { id: "p_alia2222", name: "Alia", role: "viewer", connected: true, sealed: false };

test("a name shared by two participants gets an id suffix", () => {
  const state = { ...emptyState(), participants: { [alia.id]: alia } };
  expect(label(state, alia)).toBe("Alia");
  const twins = { ...state, participants: { ...state.participants, [twin.id]: twin } };
  expect(label(twins, alia)).toBe("Alia #1111");
  expect(label(twins, twin)).toBe("Alia #2222");
});

test("a rule is shown with its action padded", () => {
  expect(ruleLine({ id: "pl_1", tool: "bash", pattern: "make *", action: "allow" })).toBe("allow bash make *");
  expect(ruleLine({ id: "pl_2", tool: "bash", pattern: "rm *", action: "ask" })).toBe("ask   bash rm *");
});

test("the run status follows what the run is waiting for", () => {
  const projection = new Projection();
  expect(status(projection)).toBe("");
  const provenance = { initiator_id: "p_host", initiator_role: "host", origin: "direct", read_only: false, handoff: false, mixed: false } as const;
  projection.state = { ...projection.state, run: { id: "r", prompt_id: "pm", provenance } };
  expect(status(projection)).toBe("… waiting for the model");
  projection.reasoning = 40;
  expect(status(projection)).toBe("… thinking (40 chars)");
  const call = { id: "t1", name: "bash", risk: "exec", subject: "ls", args: {}, protected: false } as const;
  projection.state = {
    ...projection.state,
    transcript: [{ id: "t1", kind: "tool", author_id: null, text: "", tool: call, ok: null, output: "", via: null, display: null, attachments: [] }],
  };
  expect(status(projection)).toBe("… running bash");
  const approval = { id: "ap", call, provenance, timeout_at: "2026-10-26T12:00:00Z", suggested_patterns: [], warnings: [], host_only: false, folder: null };
  projection.state = { ...projection.state, approvals: { ap: approval } };
  expect(status(projection)).toBe("… waiting for host approval");
});

test.each(["Claude Code · claude-sonnet-5-5", "Codex CLI · gpt-6.1-sol"])("OAuth connections hide the context meter: %s", (agent) => {
  const state = { ...emptyState(), agent, context: { tokens: 96000, window: 128000, compact_at: 0.75, parts: [], hit: null } };
  expect(contextMeter(state)).toBeNull();
  expect(state.context.tokens).toBe(96000);
  expect(contextMeter({ ...state, agent: "Anthropic · claude-opus-5-5" })).toEqual({ percent: 100, tokens: "96K", window: "96K", level: "danger" });
});

test("the context meter measures against the compaction point, not the model's window", () => {
  const context = { tokens: 139_000, window: 1_000_000, compact_at: 0.16, parts: [], hit: null };
  const state = { ...emptyState(), agent: "Anthropic · claude-opus-5-5", context };
  expect(contextShare(context)).toBeCloseTo(0.8675);
  expect(contextMeter(state)).toEqual({ percent: 87, tokens: "139K", window: "160K", level: "warn" });
});
