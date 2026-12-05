import { describe, expect, test } from "vitest";
import { canBeApprover, canHandOver } from "./people";
import type { Participant, SessionState } from "./protocol";

const person = (over: Partial<Participant> = {}): Participant => ({ id: "p_1", name: "Alia", role: "participant", connected: true, ...over }) as Participant;
const state = (handover: SessionState["handover"] = null) => ({ handover }) as SessionState;

describe("canHandOver", () => {
  test("the host can offer the seat to someone who is here and may write", () => {
    expect(canHandOver(state(), person(), true)).toBe(true);
  });

  test("nobody else can, and not to a viewer, someone away or the host", () => {
    expect(canHandOver(state(), person(), false)).toBe(false);
    expect(canHandOver(state(), person({ role: "viewer" }), true)).toBe(false);
    expect(canHandOver(state(), person({ connected: false }), true)).toBe(false);
    expect(canHandOver(state(), person({ role: "host" }), true)).toBe(false);
  });

  test("while an offer stands no second one is made", () => {
    expect(canHandOver(state({ participant_id: "p_2", name: "Bob", accepted: false }), person(), true)).toBe(false);
  });
});

test("only a participant can be named to approve", () => {
  expect(canBeApprover(person())).toBe(true);
  expect(canBeApprover(person({ role: "viewer" }))).toBe(false);
  expect(canBeApprover(person({ role: "host" }))).toBe(false);
});
