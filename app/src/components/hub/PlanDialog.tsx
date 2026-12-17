// The organization's plan (ADR 0042): what applies now and why, and the way to the payment provider's
// own pages. A card is never typed here.
import { useEffect, useRef, useState } from "react";
import type { BillingInterval, Organization, OrgBilling } from "@plural/client";
import { lang, t } from "~/i18n";
import { reason, shell } from "~/platform";
import { hub, useBilling } from "~/state/hub";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";

// Dollars for one person who shares, a month. Shown only: the payment page charges what is set at the provider.
const PRICE: Record<BillingInterval, number> = { month: 20, year: 16 };

const day = (iso: string) => new Intl.DateTimeFormat(lang(), { day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));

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
  return { name: t("Free"), next: t("Up to {people} people who share, {channels} channels and {rooms} shared sessions.", { people: 3, channels: 2, rooms: 5 }) };
}

export interface PlanCardProps {
  billing: OrgBilling;
  plan: Organization["plan"];
  owner: boolean;
  busy: boolean;
  onPay: (interval: BillingInterval) => void;
  onManage: () => void;
}

export function PlanCard({ billing, plan, owner, busy, onPay, onManage }: PlanCardProps) {
  const [interval, setInterval] = useState<BillingInterval>("year");
  const { name, next } = planWords(billing, plan);
  const { subscription, contributors } = billing;
  const places = Math.max(1, contributors);
  return (
    <>
      <section className="rounded-xl border bg-card/40 p-4">
        <p className="text-base font-semibold">{name}</p>
        <p className={subscription?.status === "past_due" ? "text-sm text-destructive-foreground" : "text-sm text-muted-foreground"}>{next}</p>
        <p className="mt-3 text-sm">
          {subscription ? t("{units} {units:place|places} paid for, {count} {count:person shares|people share} sessions now.", { units: subscription.units, count: contributors }) : t("{count} {count:person shares|people share} sessions now.", { count: contributors })}
        </p>
        {subscription ? <p className="text-xs text-muted-foreground">{t("The number paid for follows who can share, within a few minutes. Guests are free.")}</p> : null}
        {subscription ? (
          <Button className="mt-3" size="sm" variant="outline" disabled={busy} onClick={onManage}>
            {busy ? <Spinner size="sm" /> : null}
            {t("Card, invoices and cancelling")}
          </Button>
        ) : null}
      </section>
      {subscription || !billing.available ? null : (
        <section className="flex flex-col gap-3 rounded-xl border p-4">
          <div>
            <p className="text-base font-semibold">{t("Team")}</p>
            <p className="text-sm text-muted-foreground">{t("No limit on who shares, channels or shared sessions. Guests are free.")}</p>
          </div>
          <div role="group" aria-label={t("How often to pay")} className="flex gap-1">
            {(["year", "month"] as const).map((item) => (
              <Button key={item} size="sm" variant={interval === item ? "outline" : "ghost"} className={interval === item ? "bg-accent" : undefined} aria-pressed={interval === item} onClick={() => setInterval(item)}>
                {t(item === "year" ? "Yearly" : "Monthly")}
              </Button>
            ))}
          </div>
          <p className="text-sm">
            <span className="text-2xl font-semibold tabular-nums">${PRICE[interval]}</span> {t("a month for each person who shares")}
          </p>
          <p className="text-xs text-muted-foreground">
            {interval === "year" ? t("{places} × ${price} × 12 = ${total} a year, plus tax.", { places, price: PRICE.year, total: places * PRICE.year * 12 }) : t("{places} × ${price} = ${total} a month, plus tax.", { places, price: PRICE.month, total: places * PRICE.month })}
          </p>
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

export function PlanDialog({ organization, owner, onChanged, onClose }: { organization: Organization; owner: boolean; onChanged: () => void; onClose: () => void }) {
  const { data: billing, error, refresh } = useBilling(organization.id);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [page, setPage] = useState<string | null>(null);
  // Back from the payment page in the browser: ask at once.
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  // The limits the rest of the window goes by come with the organization, so it is read again too.
  const source = billing?.source;
  const seen = useRef(source);
  useEffect(() => {
    if (source === undefined || source === seen.current) return;
    if (seen.current !== undefined) {
      setPage(null);
      onChanged();
    }
    seen.current = source;
  }, [source, onChanged]);
  const open = async (ask: () => Promise<{ url: string }>) => {
    setBusy(true);
    setProblem(null);
    setPage(null);
    try {
      const { url } = await ask();
      setPage(url);
      await shell().openUrl(url);
    } catch (failure) {
      setProblem(t(reason(failure)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Plan")}</DialogTitle>
          <DialogDescription>{organization.name}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          {billing !== null ? (
            <PlanCard billing={billing} plan={organization.plan} owner={owner} busy={busy} onPay={(interval) => void open(() => hub().startCheckout(organization.id, interval))} onManage={() => void open(() => hub().billingPortal(organization.id))} />
          ) : error === null ? (
            <Spinner />
          ) : null}
          {page !== null ? (
            // A browser may stop a page opened after waiting for the hub.
            <p role="status" className="text-sm text-muted-foreground">
              {t("The page opened in your browser.")}{" "}
              <a className="underline" href={page} target="_blank" rel="noopener noreferrer">
                {t("Open it again")}
              </a>
            </p>
          ) : null}
          {problem !== null || (error !== null && billing === null) ? (
            <p role="alert" className="text-sm text-destructive-foreground">{problem ?? t(reason(error))}</p>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
