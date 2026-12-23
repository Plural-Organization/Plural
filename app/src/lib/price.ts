// What a plan comes to (ADR 0042). Shown only: the payment page charges what is set at the provider.
import type { BillingInterval, OrgBilling } from "@plural/client";

/** Dollars for one member, a month. */
export const PRICE: Record<BillingInterval, number> = { month: 20, year: 16 };
/** What the free plan has room for (`FREE` in the hub's rules). */
export const FREE = { members: 3, channels: 2, rooms: 5 } as const;

/** What `members` cost: nothing while they fit the free plan, else everyone is paid for. */
export function teamPrice(members: number, interval: BillingInterval): { month: number; charge: number } {
  const month = members * PRICE[interval];
  return { month, charge: interval === "year" ? month * 12 : month };
}

/** Whether the person asking is the one who pays, which a new owner is not. A hub that does not say: the owner. */
export const youPay = (billing: OrgBilling | null | undefined, owner: boolean): boolean => billing?.subscription != null && (billing.subscription.yours ?? owner);

/** What all of `billings` cost whoever pays: a month in all, and the charge that comes first. A cancelled one is not charged again. */
export function owed(billings: readonly (OrgBilling | null | undefined)[]): { month: number; next: { at: string; charge: number; interval: BillingInterval } | null } {
  let month = 0;
  let next: { at: string; charge: number; interval: BillingInterval } | null = null;
  for (const billing of billings) {
    const subscription = billing?.subscription;
    if (!subscription || subscription.cancel_at_period_end) continue;
    const price = teamPrice(subscription.units, subscription.interval);
    month += price.month;
    if (next === null || subscription.current_period_end < next.at) next = { at: subscription.current_period_end, charge: price.charge, interval: subscription.interval };
  }
  return { month, next };
}
