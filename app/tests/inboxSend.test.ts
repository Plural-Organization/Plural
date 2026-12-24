import { describe, expect, it, vi } from "vitest";
import { HubError, parseSend, type OrganizationView, type OrgMember } from "@plural/client";
import { sendToColleague, type InboxHub } from "../src/state/inboxSend";

vi.mock("~/i18n", async () => ({ t: (await import("./i18nMock")).t, lang: () => "en" }));

const member = (account_id: string, name: string): OrgMember => ({ organization_id: "o", account_id, name, role: "member", billing_role: "guest", seat_status: "none", joined_at: "2026-12-06T00:00:00Z", invite_id: null, about: null, avatar: null, pronouns: null });
const view = (id: string, me: string): OrganizationView => ({ organization: { id } as OrganizationView["organization"], me: member(me, "Vlad") });

function fake(orgs: Record<string, OrgMember[]>, mine = "acc_me", old = false) {
  const sent: unknown[] = [];
  const hub: InboxHub = {
    organizations: async () => Object.keys(orgs).map((id) => view(id, mine)),
    members: async (id) => orgs[id] ?? [],
    sendToInbox: async (item) => {
      sent.push(item);
      if (item.text === "refuse") throw new Error("too many open");
      if (old && item.kind === "handoff") throw new HubError(422, "validation_failed", "kind: not a valid value");
      return {} as never;
    },
  };
  return { hub, sent };
}

const ask = (target: string, text = "look at the handler") => parseSend("ask", `@${target} ${text}`)!;

describe("sending to a colleague", () => {
  it("sends to the one person who is meant, in their organization", async () => {
    const { hub, sent } = fake({ org_1: [member("acc_me", "Vlad"), member("acc_a", "Aigerim")], org_2: [member("acc_me", "Vlad")] });
    expect(await sendToColleague(hub, ask("aigerim"), "r_1", "k")).toEqual({ ok: true, to: "Aigerim", organization: "org_1" });
    expect(sent).toEqual([{ organization: "org_1", toAccount: "acc_a", kind: "ask", text: "look at the handler", fromRoom: "r_1" }]);
  });

  it("does not guess between two people of one name, in one organization or two", async () => {
    const two = fake({ org_1: [member("acc_a", "Aigerim"), member("acc_b", "Aigerim")] });
    expect(await sendToColleague(two.hub, ask("Aigerim"), null, "k")).toEqual({ ok: false, problem: "ambiguous" });
    const across = fake({ org_1: [member("acc_a", "Aigerim")], org_2: [member("acc_b", "Aigerim")] });
    expect(await sendToColleague(across.hub, ask("Aigerim"), null, "k")).toEqual({ ok: false, problem: "ambiguous" });
    expect([...two.sent, ...across.sent]).toEqual([]);
  });

  it("sends to one person who shares two organizations with the sender", async () => {
    const both = fake({ org_1: [member("acc_a", "Aigerim")], org_2: [member("acc_a", "Aigerim")] });
    expect(await sendToColleague(both.hub, ask("Aigerim"), null, "k")).toEqual({ ok: true, to: "Aigerim", organization: "org_1" });
    expect(both.sent).toHaveLength(1);
  });

  it("says so when the hub does not answer at all", async () => {
    const down: InboxHub = { ...fake({}).hub, organizations: async () => Promise.reject(new Error("signed out")) };
    expect(await sendToColleague(down, ask("a"), null, "k")).toEqual({ ok: false, problem: "refused", detail: "signed out" });
  });

  it("says why nothing was sent", async () => {
    expect(await sendToColleague(fake({}).hub, ask("a"), null, "k")).toEqual({ ok: false, problem: "no_organization" });
    const alone = fake({ org_1: [member("acc_me", "Vlad")] });
    expect(await sendToColleague(alone.hub, ask("Vlad"), null, "k")).toEqual({ ok: false, problem: "self" });
    expect(await sendToColleague(alone.hub, ask("Nobody"), null, "k")).toEqual({ ok: false, problem: "none" });
    expect(alone.sent).toEqual([]);
  });

  it("sends a handoff as its own kind, and as a task that says so to a hub without it", async () => {
    const handoff = parseSend("handoff", "@Aigerim the sidebar redesign")!;
    const today = fake({ org_1: [member("acc_a", "Aigerim")] });
    expect((await sendToColleague(today.hub, handoff, null, "k")).ok).toBe(true);
    expect(today.sent).toEqual([{ organization: "org_1", toAccount: "acc_a", kind: "handoff", text: "the sidebar redesign" }]);

    const older = fake({ org_1: [member("acc_a", "Aigerim")] }, "acc_me", true);
    expect(await sendToColleague(older.hub, handoff, null, "k")).toEqual({ ok: true, to: "Aigerim", organization: "org_1" });
    const [, retried] = older.sent as { kind: string; text: string }[];
    expect(retried!.kind).toBe("task");
    expect(retried!.text).toMatch(/^Hand over your work[\s\S]*the sidebar redesign$/);
  });

  it("passes the hub's refusal on", async () => {
    const { hub } = fake({ org_1: [member("acc_a", "Aigerim")] });
    expect(await sendToColleague(hub, ask("Aigerim", "refuse"), null, "k")).toEqual({ ok: false, problem: "refused", detail: "too many open" });
  });
});
