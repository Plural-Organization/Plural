// Every organization's plan in one place: what this account pays in all, who pays for the rest, and for the
// one picked, its price, its people and what the free plan has left.
import type { OrganizationView, OrgBilling, OrgMember } from "@plural/client";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { money } from "~/lib/money";
import { FREE, owed, PRICE, youPay } from "~/lib/price";
import { cn } from "~/lib/utils";
import { reason, shell } from "~/platform";
import { canShare, hub, memberActions, sharingFull, useBillings, useOrganization, type Organized } from "~/state/hub";
import { PersonAvatar } from "../hub/people";
import { OrgFace } from "../OrgRail";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { PlanCalculator } from "./PlanCalculator";
import { day, memberCost, PlanCard, planWords } from "./PlanCard";
import { Outcome, Page, Section } from "./SettingsKit";

/** What the page is given from outside Settings. */
export interface PlansOf {
  /** Null until the hub has answered. */
  organizations: readonly OrganizationView[] | null;
  /** The organization to open on. */
  initial: string | null;
  onChanged: () => void;
}

const runs = (view: OrganizationView) => view.me.role !== "member";

export function Plans({ signedIn, organizations, initial, onChanged, onSignIn }: PlansOf & { signedIn: boolean; onSignIn: () => void }) {
  const views = organizations ?? [];
  // The hub tells only who runs an organization what is paid for it.
  const run = views.filter(runs);
  const billings = useBillings(run.map((view) => view.organization.id));
  const billingOf = (view: OrganizationView) => (runs(view) ? billings.data[run.indexOf(view)] : null);
  const pays = (view: OrganizationView) => youPay(billingOf(view), view.me.role === "owner");
  const own = (view: OrganizationView) => view.me.role === "owner" && !billingOf(view)?.subscription;
  const silent = run.filter((view) => billingOf(view) === undefined);
  const known = views.filter((view) => !silent.includes(view));
  const groups = [
    { title: t("You pay"), views: known.filter(pays) },
    { title: t("Yours, nothing to pay"), views: known.filter(own) },
    { title: t("Someone else pays"), views: known.filter((view) => !pays(view) && !own(view)) },
    { title: t("Not known yet"), views: silent },
  ].filter((group) => group.views.length > 0);
  const [picked, setPicked] = useState(initial);
  const shown = views.find((view) => view.organization.id === picked) ?? groups[0]?.views[0] ?? null;
  const { month, next } = owed(known.filter(pays).map(billingOf));
  const refresh = () => {
    billings.refresh();
    onChanged();
  };

  const page = (children: React.ReactNode) => (
    <Page title="Plans" note="Each organization has a plan of its own. You pay only for the ones you subscribed yourself.">
      {children}
    </Page>
  );
  if (!signedIn || organizations?.length === 0) {
    return page(
      <>
        <div className="flex flex-wrap items-center gap-4 rounded-2xl border bg-card p-5">
          <p className="min-w-0 flex-1 basis-64 text-sm text-pretty">{signedIn ? t("You are in no organization yet. Working alone costs nothing.") : t("Sign in to see the plans of your organizations.")}</p>
          {signedIn ? null : <Button onClick={onSignIn}>{t("Sign in")}</Button>}
        </div>
        <div data-tour="plans-price" className="rounded-2xl border bg-card p-5"><PlanCalculator /></div>
      </>,
    );
  }
  // Which group each belongs to is known only once the hub said what is paid for.
  if (organizations === null || (silent.length > 0 && billings.error === null)) return page(<Spinner tone="muted" />);

  return page(
    <>
      <div data-tour="plans-total" className="flex flex-wrap items-end gap-x-10 gap-y-4 rounded-2xl border bg-card p-5">
        <div className="flex flex-col gap-1.5">
          <p className="text-sm text-muted-foreground">{t("You pay in all")}</p>
          {silent.length > 0 ? (
            <p className="text-lg font-semibold">{t("Not known yet")}</p>
          ) : (
            <p className="flex items-baseline gap-2">
              <span className="font-(family-name:--font-display) text-5xl leading-none font-bold tracking-tight">${money(month)}</span>
              <span className="text-sm text-muted-foreground">{t("a month")}</span>
            </p>
          )}
        </div>
        <p className="min-w-0 flex-1 basis-56 text-sm text-pretty text-muted-foreground">
          {silent.length > 0 ? t("There is no total yet: the hub did not answer for {names}.", { names: silent.map((view) => view.organization.name).join(", ") }) : next === null ? t("Nothing will be charged.") : t(next.interval === "month" ? "Next charge: ${total} plus tax on {date}, adjusted for members who joined or left since the last one." : "Next charge: ${total} plus tax on {date}.", { total: money(next.charge), date: day(next.at) })}
        </p>
      </div>
      {silent.length > 0 && billings.error !== null ? <Outcome tone="danger">{t(reason(billings.error))}</Outcome> : null}
      <div className="grid items-start gap-6 @4xl:grid-cols-[17rem_minmax(0,1fr)]">
        <nav data-tour="plans-list" aria-label={t("Organizations")} className="flex min-w-0 flex-col gap-4">
          {groups.map((group) => (
            <div key={group.title} className="flex flex-col gap-1">
              <p className="px-2.5 text-xs font-medium text-muted-foreground">{group.title}</p>
              {group.views.map((view) => {
                const { organization } = view;
                const billing = billingOf(view);
                const note = billing ? planWords(billing, organization.plan).name : canShare(view.me) ? t("Member") : t("Guest");
                const late = billing?.subscription?.status === "past_due";
                return (
                  <button
                    key={organization.id}
                    type="button"
                    aria-current={view === shown || undefined}
                    onClick={() => setPicked(organization.id)}
                    className={cn("flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2 text-start transition-colors outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring", view === shown && "bg-foreground/[0.07]")}
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-xl text-xs font-semibold text-white" style={{ background: organization.banner_color }}>
                      <OrgFace name={organization.name} logo={organization.logo} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{organization.name}</span>
                      <span className={cn("block truncate text-xs", late ? "text-destructive-foreground" : "text-muted-foreground")}>{late ? t("Payment failed") : note}</span>
                    </span>
                    {pays(view) ? <span className="shrink-0 text-sm font-semibold tabular-nums">${money(owed([billing]).month)}</span> : null}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        {shown !== null ? <Details key={shown.organization.id} view={shown} billing={billingOf(shown)} onChanged={refresh} onAsk={billings.refresh} /> : null}
      </div>
    </>,
  );
}

function Details({ view, billing, onChanged, onAsk }: { view: OrganizationView; billing: OrgBilling | null | undefined; onChanged: () => void; onAsk: () => void }) {
  const { organization, me } = view;
  const { data: organized, refresh } = useOrganization(organization.id);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [page, setPage] = useState<string | null>(null);
  // Back from the payment page in the browser: ask at once.
  useEffect(() => {
    window.addEventListener("focus", onAsk);
    return () => window.removeEventListener("focus", onAsk);
  }, [onAsk]);
  // The limits the rest of the app goes by come with the organization, so it is read again too.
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
  const owner = organized?.members.find((member) => member.role === "owner");
  const members = organized?.members.filter(canShare).length ?? 0;
  const limit = organization.entitlements.contributor_limit;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <h2 className="text-2xl font-bold tracking-tight break-words">{organization.name}</h2>
      {!runs(view) ? (
        <section className="flex flex-col gap-1.5 rounded-2xl border bg-card p-5">
          <p className="text-lg font-semibold">{t("You pay nothing here")}</p>
          <p className="text-sm text-pretty text-muted-foreground">
            {owner ? t("{name} owns the organization and takes care of its plan.", { name: owner.name }) : t("Its owner takes care of the plan.")} {canShare(me) ? t("You are a member: you share your own sessions with the team.") : t("You are a guest: you watch, write in the chat and help in others' sessions. An admin can make you a member.")}
          </p>
        </section>
      ) : billing ? (
        <PlanCard billing={billing} plan={organization.plan} capped={limit !== null} owner={me.role === "owner"} busy={busy} onPay={(interval) => void open(() => hub().startCheckout(organization.id, interval))} onManage={() => void open(() => hub().billingPortal(organization.id))} />
      ) : null}
      {page !== null ? (
        // A browser may stop a page opened after waiting for the hub.
        <Outcome tone="muted">
          {t("The page opened in your browser.")} <a className="underline" href={page} target="_blank" rel="noopener noreferrer">{t("Open it again")}</a>
        </Outcome>
      ) : null}
      {problem !== null ? <Outcome tone="danger">{problem}</Outcome> : null}
      {runs(view) && organized !== null ? (
        <>
          {billing?.source === "trial" && members > FREE.members ? <Outcome tone="muted">{t("After the trial the free plan has room for {limit} members, and there are {members} now. Pay for Team or make some of them guests, or sessions can no longer be shared.", { members, limit: FREE.members })}</Outcome> : null}
          {limit !== null && members > limit ? <Outcome tone="danger">{t(billing?.source === "subscription" ? "There are {members} members and the plan pays for {limit}. Until some become guests or more places are paid for, sessions cannot be shared." : "There are {members} members and the free plan has room for {limit}. Until some become guests or the plan is paid for, sessions cannot be shared.", { members, limit })}</Outcome> : null}
          <Room view={view} organized={organized} members={members} rooms={billing?.rooms ?? null} />
          <div data-tour="plans-people">
            <People
              view={view}
              billing={billing}
              people={organized.members}
              onChanged={() => {
                refresh();
                onChanged();
              }}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

/** What the plan has room for and how much of it is taken; nothing where it has no limits. `rooms` counts also
 * the shared sessions this person cannot see; null from a hub that does not say. */
function Room({ view, organized, members, rooms }: { view: OrganizationView; organized: Organized; members: number; rooms: number | null }) {
  const limits = view.organization.entitlements;
  const bars = [
    { name: t("Members"), used: members, limit: limits.contributor_limit },
    { name: t("Channels"), used: organized.channels.length, limit: limits.channel_limit },
    { name: t("Shared sessions"), used: rooms ?? Object.values(organized.rooms).flat().length, limit: limits.active_shared_room_limit },
  ].filter((bar) => typeof bar.limit === "number") as { name: string; used: number; limit: number }[];
  if (bars.length === 0) return null;
  return (
    <Section title="Room on the plan">
      {bars.map((bar) => (
        <div key={bar.name} className="flex flex-col gap-2 px-4 py-3.5">
          <p className="flex justify-between gap-3 text-sm"><span>{bar.name}</span> <span className="font-medium tabular-nums">{t("{used} of {limit}", { used: bar.used, limit: bar.limit })}</span></p>
          <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
            <div className={cn("h-full rounded-full", bar.used >= bar.limit ? "bg-warning" : "bg-foreground")} style={{ width: `${Math.min(100, (bar.used / Math.max(1, bar.limit)) * 100)}%` }} />
          </div>
        </div>
      ))}
    </Section>
  );
}

function People({ view, billing, people, onChanged }: { view: OrganizationView; billing: OrgBilling | null | undefined; people: readonly OrgMember[]; onChanged: () => void }) {
  const { organization, me } = view;
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const subscription = billing?.subscription ?? null;
  const price = subscription === null ? null : PRICE[subscription.interval];
  const renews = subscription !== null && !subscription.cancel_at_period_end;
  const full = sharingFull(organization, people);
  // Who is paid for comes first.
  const sorted = [...people].sort((a, b) => Number(canShare(b)) - Number(canShare(a)) || a.name.localeCompare(b.name));
  const change = async (member: OrgMember) => {
    setBusy(true);
    setProblem(null);
    try {
      await hub().updateMember(organization.id, member.account_id, { billingRole: canShare(member) ? "guest" : "contributor" });
      setAsking(null);
      onChanged();
    } catch (error) {
      setProblem(t(reason(error)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="People" note={price === null ? "Members share their own sessions. Guests watch, write in the chat and help." : t("Members are paid for, ${price} a month each. Guests are free.", { price })}>
      {sorted.map((member) => {
        const paid = canShare(member);
        const actions = memberActions(me, member);
        const may = actions.includes("share") || actions.includes("unshare");
        return (
          <div key={member.account_id} className="flex flex-col gap-3 px-4 py-3">
            <div className="flex items-center gap-3">
              <PersonAvatar profile={undefined} account={member.account_id} name={member.name} size={32} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{member.name}{member.account_id === me.account_id ? <span className="font-normal text-muted-foreground"> · {t("You")}</span> : null}</span>
                <span className="block truncate text-xs text-muted-foreground">{member.role === "owner" ? t("Owner") : member.role === "admin" ? t("Admin") : null}</span>
              </span>
              {price === null ? null : <span className="text-sm text-muted-foreground tabular-nums">{paid ? `$${price}` : t("free")}</span>}
              {may ? (
                <Menu>
                  {/* Not offered while the hub has not said what one more member costs. */}
                  <MenuTrigger render={<Button size="sm" variant="outline" className="min-w-28 justify-between" disabled={busy || billing === undefined} />} aria-label={t("{name}: member or guest", { name: member.name })}>
                    {paid ? t("Member") : t("Guest")} <ChevronDownIcon />
                  </MenuTrigger>
                  <MenuPopup align="end" className="max-w-72">
                    {([true, false] as const).map((as) => (
                      <MenuItem key={String(as)} disabled={as === paid || (as && full)} onClick={() => (setProblem(null), setAsking(member.account_id))}>
                        <span className="flex flex-col">
                          <span className="font-medium">{as ? t("Member") : t("Guest")}</span>
                          <span className="text-xs text-pretty text-muted-foreground">{as ? (full && !paid ? t("No room on the plan for one more") : t("Shares their own sessions")) : t("Watches and helps, free")}</span>
                        </span>
                      </MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
              ) : (
                <span className="px-3 text-sm">{paid ? t("Member") : t("Guest")}</span>
              )}
            </div>
            {asking === member.account_id ? (
              <div className="flex flex-col gap-3 rounded-xl bg-foreground/[0.05] p-3.5">
                <p className="text-sm text-pretty">
                  {paid
                    ? `${t("{name} will not be able to share sessions in {organization}. Sessions they already shared stay listed but stop updating. If the link they were invited by lets people share, it stops working for everyone.", { name: member.name, organization: organization.name })}${renews ? ` ${t("The plan gets ${price} a month cheaper.", { price: PRICE[subscription.interval] })}` : ""}`
                    : (memberCost(member.name, subscription) ?? t("{name} will be able to share their own sessions in {organization}.", { name: member.name, organization: organization.name }))}
                </p>
                {problem !== null ? <Outcome tone="danger">{problem}</Outcome> : null}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy} onClick={() => void change(member)}>
                    {busy ? <Spinner size="sm" /> : null}
                    {paid ? t("Make a guest") : t("Make a member")}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(null)}>{t("Cancel")}</Button>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </Section>
  );
}
