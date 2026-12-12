import { describe, expect, it } from "vitest";
import { findColleague, isSendCommand, parseSend } from "./inbox-send";
import type { OrgMember } from "./protocol/hub";

const member = (account_id: string, name: string): OrgMember => ({ organization_id: "org_1", account_id, name, role: "member", billing_role: "guest", seat_status: "none", joined_at: "2026-12-06T00:00:00Z", invite_id: null, about: null, avatar: null, pronouns: null, agent_writes_context: false });
const people = [member("acc_me", "Vlad"), member("acc_a", "Aigerim"), member("acc_b", "Tamirlan"), member("acc_c", "aigerim")];

describe("inbox commands", () => {
  it("names the five commands and what they send", () => {
    expect(["ask", "task", "review", "handoff", "tell"].every(isSendCommand)).toBe(true);
    expect(parseSend("handoff", "@Tamirlan the sidebar redesign")).toEqual({ kind: "handoff", target: "Tamirlan", text: "the sidebar redesign" });
    expect(isSendCommand("brief")).toBe(false);
    expect(isSendCommand("toString")).toBe(false);
    expect(parseSend("tell", "@Tamirlan fyi")?.kind).toBe("message");
    expect(parseSend("review", "@Tamirlan the branch")?.kind).toBe("review");
  });

  it("reads the name and the text", () => {
    expect(parseSend("ask", "@Aigerim look at how your account handler works")).toEqual({ kind: "ask", target: "Aigerim", text: "look at how your account handler works" });
    expect(parseSend("task", '@"Aigerim K" fix it\nthen test')).toEqual({ kind: "task", target: "Aigerim K", text: "fix it\nthen test" });
  });

  it("refuses what is not a command to someone with a text", () => {
    for (const bad of ["", "Aigerim hello", "@Aigerim", "@Aigerim   ", "@ hello", `@A ${"x".repeat(8_001)}`]) {
      expect(parseSend("ask", bad), bad).toBeNull();
    }
  });

  it("finds a colleague, never the sender and never a guess", () => {
    expect(findColleague("tamirlan", people, "acc_me")).toMatchObject({ ok: true, member: { account_id: "acc_b" } });
    expect(findColleague("acc_a", people, "acc_me")).toMatchObject({ ok: true, member: { account_id: "acc_a" } });
    expect(findColleague("aigerim", people, "acc_me")).toEqual({ ok: false, reason: "ambiguous" });
    expect(findColleague("Vlad", people, "acc_me")).toEqual({ ok: false, reason: "self" });
    expect(findColleague("nobody", people, "acc_me")).toEqual({ ok: false, reason: "none" });
  });
});
