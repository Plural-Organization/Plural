import { expect, test } from "vitest";
import { approvalChoices, approvalDecisionFor, callText, defaultApprovalChoice, emptyState, inboxRequests, participantName, type ApprovalView, type SessionState } from "../src";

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

test("what a call puts into a file and takes out of it is read before it is allowed", () => {
  const text = (name: string, args: object) => callText({ id: "c", name, risk: "write", subject: "a.py", args, protected: false } as never);
  expect(text("write", { path: "a.py", content: "one\r+ two\nthree\n" })).toBe("a.py\n+ one\n+ + two\n+ three");
  expect(text("write", { path: "a.py", content: "" })).toBe("a.py");
  expect(text("edit", { path: "a.py", old: "one", new: "two", replace_all: true })).toBe("a.py\nreplace_all\n- one\n+ two");
  expect(text("multi_edit", { path: "a.py", edits: [{ old: "a\nb", new: "c" }, { old: "x", new: "" }] })).toBe("a.py\n- a\n- b\n+ c\n\n- x");
  // Not the shape known here: all of it is shown.
  expect(text("edit", { path: "a.py", odd: 1 })).toContain('"odd": 1');
});
