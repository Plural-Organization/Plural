import { expect, test } from "vitest";
import { approvalChoices, approvalDecisionFor, defaultApprovalChoice, emptyState, inboxRequests, participantName, type ApprovalView, type SessionState } from "../src";

const call = { id: "ap1", folder: null, suggested_patterns: ["npm run*"] } as unknown as ApprovalView;
const folder = { id: "ap2", folder: { folder: "/srv", write: false, broad: false } } as unknown as ApprovalView;

test("requests come in one order: approvals, joins, access, briefings, proposals", () => {
  const state = {
    ...emptyState(),
    proposals: { pr1: { id: "pr1" } },
    approvals: { ap1: call },
    join_requests: { j1: { id: "j1" } },
    access_requests: { p_cleo: { participant_id: "p_cleo" } },
  } as unknown as SessionState;
  expect(inboxRequests(state).map((item) => [item.kind, item.id])).toEqual([
    ["approval", "ap1"],
    ["join", "j1"],
    ["access", "p_cleo"],
    ["proposal", "pr1"],
  ]);
});

test("a person who left is named by their id", () => {
  expect(participantName(emptyState(), "p_gone")).toBe("p_gone");
});

test("a key answers only the kind of approval it belongs to", () => {
  expect(approvalChoices(call).map((choice) => choice.decision)).toEqual(["once", "always", "reject", "block"]);
  expect(approvalDecisionFor(call, "y")).toBe("once");
  expect(approvalDecisionFor(call, "r")).toBeUndefined();
  expect(approvalDecisionFor(folder, "w")).toBe("write");
  expect(approvalDecisionFor(folder, "y")).toBeUndefined();
});

test("enter refuses a folder request until a wider answer is chosen", () => {
  expect(approvalChoices(folder)[defaultApprovalChoice(folder)]?.decision).toBe("reject");
  expect(approvalChoices(call)[defaultApprovalChoice(call)]?.decision).toBe("once");
});

test("always is offered only where there is something to remember", () => {
  const destructive = { ...call, suggested_patterns: [] } as ApprovalView;
  expect(approvalChoices(destructive).map((choice) => choice.decision)).toEqual(["once", "reject", "block"]);
  expect(approvalDecisionFor(destructive, "a")).toBeUndefined();
});
