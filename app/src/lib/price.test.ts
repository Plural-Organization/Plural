import type { OrgBilling } from "@plural/client";
import { expect, it } from "vitest";
import { owed, teamPrice } from "./price";

const paid = (units: number, interval: "month" | "year", ends: string, over: object = {}): OrgBilling => ({ available: true, contributors: units, source: "subscription", until: ends, subscription: { cancel_at_period_end: false, current_period_end: ends, interval, status: "active", units, yours: true, ...over }, rooms: null });

it("a year is charged at once and is cheaper a month", () => {
  expect(teamPrice(5, "month")).toEqual({ month: 100, charge: 100 });
  expect(teamPrice(5, "year")).toEqual({ month: 80, charge: 960 });
});

it("adds up what is paid for and finds the first charge", () => {
  const free: OrgBilling = { available: true, contributors: 2, source: "free", until: null, rooms: null, subscription: null };
  expect(owed([paid(4, "month", "2027-02-01T00:00:00Z"), free, null, paid(6, "year", "2027-01-20T00:00:00Z")])).toEqual({ month: 176, next: { at: "2027-01-20T00:00:00Z", charge: 1152, interval: "year" } });
  // A cancelled one is not charged again.
  expect(owed([paid(4, "month", "2027-02-01T00:00:00Z", { cancel_at_period_end: true })])).toEqual({ month: 0, next: null });
});
