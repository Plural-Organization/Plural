import { describe, expect, test } from "vitest";
import { approvalChoices, approvalDecisionFor, approverRequests, emptyState, isApprover, lastingScope, reduce } from "../src";
import type { ApprovalView, Event, SessionState } from "../src";

const fold = (state: SessionState, event: object, seq: number): SessionState =>
  reduce(state, { seq, id: `e${seq}`, ts: "2026-11-26T00:00:00Z", actor_id: null, event: event as Event });

const ASKING = (id: string, initiator: string, folder = false): ApprovalView =>
  ({
    id,
    call: { id: "c1", name: "bash", risk: "exec", subject: "make test", args: {}, protected: false },
    provenance: { initiator_id: initiator, initiator_role: "participant", origin: "direct", read_only: false, handoff: false, mixed: false },
    timeout_at: "2026-11-26T00:05:00Z",
    suggested_patterns: ["npm run*"],
    warnings: [],
    host_only: false,
    folder: folder ? { folder: "/etc", write: false, broad: false } : null,
  }) as ApprovalView;

function room(over: Partial<SessionState> = {}): SessionState {
  return {
    ...emptyState(),
    participants: {
      p_host: { id: "p_host", name: "Host", role: "host", connected: true, sealed: false },
      p_alia: { id: "p_alia", name: "Alia", role: "participant", connected: true, sealed: false },
      p_bek: { id: "p_bek", name: "Bek", role: "participant", connected: true, sealed: false },
      p_cleo: { id: "p_cleo", name: "Cleo", role: "viewer", connected: true, sealed: false },
    },
    ...over,
  };
}

describe("approvers", () => {
  test("only a named participant is an approver", () => {
    const state = room({ approvers: ["p_bek", "p_cleo"] });
    expect(isApprover(state, "p_bek")).toBe(true);
    expect(isApprover(state, "p_alia")).toBe(false);
    expect(isApprover(state, "p_cleo")).toBe(false);
    expect(isApprover(state, null)).toBe(false);
  });

  test("an approver sees other people's calls, never their own or a folder outside the session", () => {
    const state = room({
      approvers: ["p_bek"],
      approvals: { a1: ASKING("a1", "p_alia"), a2: ASKING("a2", "p_bek"), a3: ASKING("a3", "p_alia", true) },
    });
    expect(approverRequests(state, "p_bek").map((item) => item.id)).toEqual(["a1"]);
  });

  test("an approver the host also trusts sees their own calls, but not a colleague's item or a run others joined", () => {
    const own = ASKING("a1", "p_bek");
    const inbox = { ...ASKING("a2", "p_bek"), provenance: { ...own.provenance, origin: "inbox" } } as ApprovalView;
    const mixed = { ...ASKING("a3", "p_bek"), provenance: { ...own.provenance, mixed: true } } as ApprovalView;
    const state = room({ approvers: ["p_bek"], trusted: ["p_bek"], approvals: { a1: own, a2: inbox, a3: mixed } });
    expect(approverRequests(state, "p_bek").map((item) => item.id)).toEqual(["a1"]);
  });

  test("a lasting yes to a web page says it covers the site, and to a search every search", () => {
    const asked = (name: string, patterns: string[]) => ({ ...ASKING("a1", "p_alia"), call: { ...ASKING("a1", "p_alia").call, name }, suggested_patterns: patterns }) as ApprovalView;
    expect(lastingScope(asked("web_fetch", ["https://a.dev/*"]))).toBe("site");
    // A host before this one remembers the one page.
    expect(lastingScope(asked("web_fetch", ["https://a.dev/page"]))).toBeNull();
    expect(lastingScope(asked("web_search", ["*"]))).toBe("searches");
    expect(lastingScope(asked("bash", ["npm run*"]))).toBeNull();
  });

  test("a command that cannot be undone is not an approver's to answer", () => {
    const state = room({ approvers: ["p_bek"], approvals: { a1: { ...ASKING("a1", "p_alia"), host_only: true } } });
    expect(approverRequests(state, "p_bek")).toEqual([]);
  });

  test("an approver answers once or refuses, and has no key for a rule", () => {
    const approval = ASKING("a1", "p_alia");
    expect(approvalChoices(approval, true).map((choice) => choice.decision)).toEqual(["once", "reject"]);
    expect(approvalChoices(approval).map((choice) => choice.decision)).toEqual(["once", "always", "reject", "block"]);
    expect(approvalDecisionFor(approval, "a", true)).toBeUndefined();
    expect(approvalDecisionFor(approval, "y", true)).toBe("once");
    expect(approvalDecisionFor(approval, "a")).toBe("always");
  });

  test("the reducer names and unnames an approver, and a lost seat or right to write ends it", () => {
    const named = fold(room(), { type: "approver.changed", participant_id: "p_bek", enabled: true }, 1);
    expect(named.approvers).toEqual(["p_bek"]);
    const twice = fold(named, { type: "approver.changed", participant_id: "p_bek", enabled: true }, 2);
    expect(twice.approvers).toEqual(["p_bek"]);
    const demoted = fold(twice, { type: "participant.role_changed", participant_id: "p_bek", role: "viewer" }, 3);
    expect(demoted.approvers).toEqual([]);
    const kicked = fold(twice, { type: "participant.revoked", participant_id: "p_bek" }, 4);
    expect(kicked.approvers).toEqual([]);
    const off = fold(twice, { type: "approver.changed", participant_id: "p_bek", enabled: false }, 5);
    expect(off.approvers).toEqual([]);
  });
});
