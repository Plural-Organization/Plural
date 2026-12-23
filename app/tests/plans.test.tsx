// The page of every organization's plan: who pays, what it comes to, and what it says when the hub did not answer.
import { renderToStaticMarkup } from "react-dom/server";
import type { OrganizationView, OrgBilling } from "@plural/client";
import { beforeEach, expect, test, vi } from "vitest";
import { Plans } from "../src/components/setup/Plans.tsx";
import { warning } from "../src/components/MembersDialog.tsx";

const hub = vi.hoisted(() => ({ billings: {} as Record<string, unknown>, organized: null as unknown }));
vi.mock("~/platform", () => ({ reason: String, shell: vi.fn() }));
vi.mock("~/i18n", async () => ({ lang: () => "en", ...(await import("./i18nMock.ts")) }));
vi.mock("../src/components/OrgRail", () => ({ OrgFace: () => null }));
vi.mock("~/state/hub", () => ({
  hub: vi.fn(),
  useBillings: (ids: string[]) => ({ data: ids.map((id) => hub.billings[id]), error: Object.values(hub.billings).includes(undefined) ? "offline" : null, refresh: () => undefined }),
  useOrganization: () => ({ data: hub.organized, error: null, refresh: () => undefined }),
  canShare: () => true,
  memberActions: () => [],
  sharingFull: () => false,
}));

const END = "2027-01-15T12:00:00Z";
const view = (id: string, role = "owner", over: object = {}) =>
  ({ organization: { id, name: id, logo: null, banner_color: "#000", plan: "team_pro", entitlements: { contributor_limit: null, channel_limit: null, active_shared_room_limit: null }, ...over }, me: { account_id: "a_me", role, billing_role: "contributor", name: "Ada" } }) as unknown as OrganizationView;
const paid = (over: object = {}, rest: Partial<OrgBilling> = {}): OrgBilling => ({ available: true, source: "subscription", until: END, contributors: 8, rooms: null, subscription: { status: "active", interval: "month", units: 8, current_period_end: END, cancel_at_period_end: false, yours: true, ...over }, ...rest });
const free: OrgBilling = { available: true, source: "free", until: null, contributors: 2, rooms: null, subscription: null };

const page = (organizations: OrganizationView[]) => renderToStaticMarkup(<Plans signedIn organizations={organizations} initial={null} onChanged={() => undefined} onSignIn={() => undefined} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

beforeEach(() => {
  hub.billings = {};
  hub.organized = null;
});

test("whoever pays is told so, whatever their role is now", () => {
  hub.billings = { Acme: paid() };
  expect(page([view("Acme", "admin")])).toMatch(/You pay in all \$160 .*You pay Acme.*Card, invoices and cancelling/);
});

test("a new owner does not pay for what the one before them subscribed", () => {
  hub.billings = { Acme: paid({ yours: false }) };
  const said = page([view("Acme")]);
  expect(said).toMatch(/You pay in all \$0 .*Nothing will be charged.*Someone else pays Acme/);
  expect(said).toContain("Somebody else pays for this plan");
  expect(said).not.toContain("Card, invoices and cancelling");
});

test("a hub that does not say who pays means the owner", () => {
  hub.billings = { Acme: paid({ yours: null }) };
  expect(page([view("Acme")])).toMatch(/You pay in all \$160 .*You pay Acme.*Card, invoices and cancelling/);
  expect(page([view("Acme", "admin")])).toMatch(/You pay in all \$0 .*Someone else pays Acme/);
});

test("there is no total while the hub has not answered for one of them, and the others stay", () => {
  hub.billings = { Acme: paid(), Beta: undefined };
  const said = page([view("Acme"), view("Beta")]);
  expect(said).not.toMatch(/You pay in all \$/);
  expect(said).not.toContain("Nothing will be charged");
  expect(said).toContain("the hub did not answer for Beta");
  expect(said).toMatch(/You pay Acme Team \$160 .*Not known yet Beta/);
});

test("an organization on a hub that takes no payments does not hold the total back", () => {
  hub.billings = { Acme: null, Beta: free };
  expect(page([view("Acme"), view("Beta")])).toMatch(/You pay in all \$0 .*Yours, nothing to pay Acme Member Beta Free/);
});

test("the plan's shared sessions are the ones its limit counts, also those this person cannot see", () => {
  const limits = { entitlements: { contributor_limit: 3, channel_limit: 2, active_shared_room_limit: 5 } };
  hub.organized = { channels: [{}], members: [], rooms: { ch_1: [{}] } };
  hub.billings = { Acme: { ...free, rooms: 4 } };
  expect(page([view("Acme", "admin", limits)])).toContain("Shared sessions 4 of 5");
  hub.billings = { Acme: free };
  expect(page([view("Acme", "admin", limits)])).toContain("Shared sessions 1 of 5");
});

test("more members than a paid plan has places for is not called the free plan's room", () => {
  const capped = { entitlements: { contributor_limit: 1, channel_limit: null, active_shared_room_limit: null } };
  const people = ["Ada", "Bo"].map((name) => ({ account_id: name, name, role: "member", billing_role: "contributor" }));
  hub.organized = { channels: [], members: people, rooms: {} };
  hub.billings = { Acme: paid({ units: 1 }) };
  const said = page([view("Acme", "owner", capped)]);
  expect(said).toContain("There are 2 members and the plan pays for 1");
  expect(said).not.toContain("free plan");
  expect(said).not.toContain("within a few minutes");
});

test("making a member asks with the price, and only where it costs something", () => {
  const asked = (billing: OrgBilling) => warning("share", { name: "Bo" }, "Acme", billing, true);
  expect(asked(paid())).toContain("$20 a month more, from the next invoice");
  expect(asked(paid({ interval: "year" }))).toContain("The rest of the year is charged at once");
  // A cancelled plan keeps the number of places it was paid for.
  expect(asked(paid({ cancel_at_period_end: true }))).toBeNull();
  expect(asked(free)).toBeNull();
});

test("whoever pays is told that handing over or leaving does not end it", () => {
  const asked = (action: "owner" | "leave" | "remove", billing: OrgBilling, owner = true) => warning(action, { name: "Bo" }, "Acme", billing, owner);
  expect(asked("owner", paid())).toMatch(/Bo becomes the owner of Acme.*You go on paying/);
  expect(asked("leave", paid(), false)).toMatch(/You lose access to Acme.*Cancel it first/);
  // The owner who took over does not know who pays, only that it is not them.
  expect(asked("remove", paid({ yours: false }))).toMatch(/Bo loses access to Acme.*If Bo pays for the plan/);
  for (const [action, billing, owner] of [["owner", free, true], ["owner", paid({ cancel_at_period_end: true }), true], ["leave", paid({ yours: null }), false], ["remove", paid(), true], ["remove", paid({ yours: false }), false]] as const) expect(asked(action, billing, owner)).not.toMatch(/pay/);
});
