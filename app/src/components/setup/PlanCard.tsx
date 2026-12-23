// What one organization pays and why (ADR 0042), and the way to the payment provider's own pages.
// A card is never typed here.
import { CreditCardIcon } from "lucide-react";
import { useState } from "react";
import type { BillingInterval, Organization, OrgBilling } from "@plural/client";
import { lang, t } from "~/i18n";
import { money } from "~/lib/money";
import { FREE, PRICE, teamPrice, youPay } from "~/lib/price";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

/** Without a stop of its own ("2027 г."), as it often ends a sentence. */
export const day = (iso: string) => new Intl.DateTimeFormat(lang(), { day: "numeric", month: "long", year: "numeric" }).format(new Date(iso)).replace(/\.$/, "");

/** The plan in a few words, and what happens to it next. */
export function planWords(billing: OrgBilling, plan: Organization["plan"]): { name: string; next: string } {
  const { source, until, subscription } = billing;
  const team = plan === "enterprise" ? "Enterprise" : t("Team");
  if (subscription?.status === "past_due") return { name: team, next: source === "subscription" && until ? t("The last payment failed. Update the card before {date} to keep the plan.", { date: day(until) }) : t("The last payment failed. Update the card to get the plan back.") };
  // A subscription that will not renew says nothing when what Plural gave lasts longer.
  if (subscription && !(subscription.cancel_at_period_end && source === "grant")) return { name: team, next: t(subscription.cancel_at_period_end ? "Cancelled. The plan stays until {date}." : "Renews on {date}.", { date: day(subscription.current_period_end) }) };
  if (source === "grant") return { name: team, next: until ? t("Given by Plural until {date}.", { date: day(until) }) : t("Given by Plural, with nothing to pay.") };
  if (source === "trial" && until) return { name: t("Trial"), next: t("Everything in Team until {date}, then the free plan.", { date: day(until) }) };
  // A subscription that is over can leave its last days behind.
  if (source === "subscription" && until) return { name: team, next: t("Cancelled. The plan stays until {date}.", { date: day(until) }) };
  return { name: t("Free"), next: t("Up to {members} members, {channels} channels and {rooms} shared sessions.", FREE) };
}

type Subscription = NonNullable<OrgBilling["subscription"]>;

/** What one more member costs, asked before they become one. Null where it costs nothing: a cancelled plan keeps its places. */
export function memberCost(name: string, subscription: Subscription | null): string | null {
  if (subscription === null || subscription.cancel_at_period_end) return null;
  const values = { name, price: PRICE[subscription.interval] };
  return subscription.interval === "year" ? t("{name} becomes a member: ${price} a month more. The rest of the year is charged at once.", values) : t("{name} becomes a member: ${price} a month more, from the next invoice.", values);
}

/** Why the number paid for is not the number of members. */
function placesNote({ cancel_at_period_end: cancelled }: Subscription, count: number, capped: boolean): string {
  if (cancelled) return t("There {count:is|are} {count} {count:member|members} now. The number paid for stays the same, as the plan is cancelled.", { count });
  if (capped) return t("There {count:is|are} {count} {count:member|members} now, and the number paid for could not be raised. Check the card.", { count });
  return t("There {count:is|are} {count} {count:member|members} now. The number paid for follows within a few minutes.", { count });
}

export function IntervalPick({ interval, onInterval }: { interval: BillingInterval; onInterval: (interval: BillingInterval) => void }) {
  return (
    <div role="group" aria-label={t("How often to pay")} className="flex rounded-[0.8125rem] bg-foreground/10 p-[3px]">
      {(["year", "month"] as const).map((item) => (
        <button key={item} type="button" aria-pressed={interval === item} onClick={() => onInterval(item)} className={cn("h-9 cursor-pointer rounded-[0.625rem] px-3.5 text-[13px] font-semibold transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring", interval === item ? "bg-foreground text-background" : "text-foreground/80 hover:text-foreground")}>
          {t(item === "year" ? "Yearly" : "Monthly")}
        </button>
      ))}
    </div>
  );
}

export interface PlanCardProps {
  billing: OrgBilling;
  plan: Organization["plan"];
  /** The members are counted against the places paid for, as those could not be raised. */
  capped: boolean;
  owner: boolean;
  busy: boolean;
  onPay: (interval: BillingInterval) => void;
  onManage: () => void;
}

/** A price a month in large, with how it comes out under it. */
function Price({ month, note }: { month: number; note: string }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="flex items-baseline gap-2">
        <span className="font-(family-name:--font-display) text-4xl leading-none font-bold tracking-tight">${money(month)}</span>
        <span className="text-sm text-muted-foreground">{t("a month")}</span>
      </p>
      <p className="text-sm text-pretty text-muted-foreground">{note}</p>
    </div>
  );
}

const maths = (members: number, interval: BillingInterval) => {
  const total = money(teamPrice(members, interval).charge);
  return interval === "year" ? t("{members} {members:member|members} × ${price} × 12 = ${total} a year, plus tax.", { members, price: PRICE.year, total }) : t("{members} {members:member|members} × ${price} = ${total} a month, plus tax.", { members, price: PRICE.month, total });
};

export function PlanCard({ billing, plan, capped, owner, busy, onPay, onManage }: PlanCardProps) {
  const [interval, setInterval] = useState<BillingInterval>("year");
  const { name, next } = planWords(billing, plan);
  const { subscription, contributors } = billing;
  const late = subscription?.status === "past_due";
  // One place is the least that can be bought.
  const members = Math.max(1, contributors);
  return (
    <>
      <section className={cn("flex flex-col gap-5 rounded-2xl border bg-card p-5", late && "border-destructive/60")}>
        <div className="flex flex-col gap-1">
          <p className="text-lg font-semibold">{name}</p>
          <p className={cn("text-sm text-pretty", late ? "text-destructive-foreground" : "text-muted-foreground")}>{next}</p>
        </div>
        {subscription ? <Price month={teamPrice(subscription.units, subscription.interval).month} note={maths(subscription.units, subscription.interval)} /> : null}
        {subscription && subscription.units !== contributors ? <p className="text-sm text-muted-foreground">{placesNote(subscription, contributors, capped)}</p> : null}
        {subscription && !youPay(billing, owner) ? (
          <p className="text-sm text-pretty text-muted-foreground">
            {t("Somebody else pays for this plan: only they see the card and the invoices and can cancel.")} {owner ? t("Once it ends, you can pay for it yourself.") : null}
          </p>
        ) : null}
        {youPay(billing, owner) ? (
          <Button className="self-start" variant={late ? "default" : "outline"} disabled={busy} onClick={onManage}>
            {busy ? <Spinner size="sm" /> : <CreditCardIcon />}
            {t("Card, invoices and cancelling")}
          </Button>
        ) : null}
      </section>
      {subscription || !billing.available || (billing.source === "grant" && billing.until === null) ? null : (
        <section className="flex flex-col gap-5 rounded-2xl border bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-lg font-semibold">{t("When you need more: Team")}</p>
              <p className="text-sm text-pretty text-muted-foreground">{t("No limit on members, channels or shared sessions. Guests are free.")}</p>
            </div>
            <IntervalPick interval={interval} onInterval={setInterval} />
          </div>
          <Price month={teamPrice(members, interval).month} note={maths(members, interval)} />
          {owner ? (
            <Button className="self-start" disabled={busy} onClick={() => onPay(interval)}>
              {busy ? <Spinner size="sm" /> : null}
              {t("Go to payment")}
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">{t("Only the owner of the organization can pay for it.")}</p>
          )}
        </section>
      )}
    </>
  );
}
