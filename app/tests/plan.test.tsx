// What the plan screen says and offers (ADR 0042).
import { renderToStaticMarkup } from "react-dom/server";
import type { OrgBilling } from "@plural/client";
import { expect, test, vi } from "vitest";
import { PlanCard, type PlanCardProps } from "../src/components/setup/PlanCard.tsx";

vi.mock("~/platform", () => ({ reason: String, shell: vi.fn() }));
vi.mock("~/state/hub", () => ({ hub: vi.fn() }));
vi.mock("~/i18n", async () => ({ lang: () => "en", ...(await import("./i18nMock.ts")) }));

const END = "2027-01-15T12:00:00Z";
const paid = (over: object = {}): Partial<OrgBilling> => ({ source: "subscription", until: END, subscription: { status: "active", interval: "year", units: 4, current_period_end: END, cancel_at_period_end: false, yours: true, ...over } });

function render(billing: Partial<OrgBilling> = {}, props: Partial<PlanCardProps> = {}) {
  const full: OrgBilling = { available: true, source: "free", until: null, contributors: 4, rooms: null, subscription: null, ...billing };
  return renderToStaticMarkup(<PlanCard billing={full} plan="team_free" capped={false} owner busy={false} onPay={() => undefined} onManage={() => undefined} {...props} />);
}

test("the owner of a free organization sees what paying comes to", () => {
  const html = render();
  expect(html).toContain("Go to payment");
  expect(html).toContain("4 members × $16 × 12 = $768 a year");
  expect(html).not.toContain("Card, invoices");
  // One place is the least that can be bought.
  expect(render({ contributors: 0 })).toContain("1 member × $16 × 12 = $192 a year");
});

test("an admin sees the price but cannot pay", () => {
  const html = render({}, { owner: false });
  expect(html).toContain("Only the owner");
  expect(html).not.toContain("Go to payment");
});

test("nothing is sold twice, nor by a hub that takes no payments", () => {
  const html = render(paid());
  expect(html).toContain("Renews on January 15, 2027");
  expect(html).toContain("Card, invoices and cancelling");
  expect(html).not.toContain("Go to payment");
  expect(render({ available: false })).not.toContain("Go to payment");
  // Given for good: there is nothing more to buy.
  expect(render({ source: "grant" })).not.toContain("Go to payment");
  expect(render({ source: "grant", until: END })).toContain("Go to payment");
});

test("the number paid for is said to follow the members only where it does", () => {
  expect(render(paid({ units: 3 }))).toContain("follows within a few minutes");
  expect(render(paid({ units: 3, cancel_at_period_end: true }))).toContain("stays the same");
  expect(render(paid({ units: 3 }), { capped: true })).toContain("could not be raised");
});

test("a cancelled plan, a failed payment, a trial and a gift each say what comes next", () => {
  expect(render(paid({ cancel_at_period_end: true }))).toContain("Cancelled. The plan stays until January 15, 2027");
  expect(render(paid({ status: "past_due" }))).toContain("Update the card before January 15, 2027");
  expect(render({ ...paid({ status: "past_due" }), source: "free", until: null })).toContain("to get the plan back");
  expect(render({ source: "trial", until: END })).toContain("then the free plan");
  expect(render({ source: "grant" }, { plan: "enterprise" })).toMatch(/Enterprise.*nothing to pay/);
  // What Plural gave and lasts longer than a cancelled subscription is what the owner is told.
  expect(render({ ...paid({ cancel_at_period_end: true }), source: "grant", until: "2027-01-23T12:00:00Z" })).toContain("Given by Plural until January 23, 2027");
});
