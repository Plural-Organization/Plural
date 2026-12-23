// Who is in an organization and which invites are still open. What a person may do here depends on their
// role; the hub holds the rules and refuses the rest.
import { CrownIcon, EllipsisIcon, LinkIcon, ShieldIcon, UserPlusIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { InviteSummary, OrganizationView, OrgBilling, OrgMember, OrgRole, Profile } from "@plural/client";
import { lang, t } from "~/i18n";
import { reason } from "~/platform";
import { youPay } from "~/lib/price";
import { cn } from "~/lib/utils";
import { agentWriteAction, canShare, hub, memberActions, sharingFull, useBillings, type MemberAction } from "~/state/hub";
import { PersonAvatar } from "./hub/people";
import { memberCost } from "./setup/PlanCard";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { Spinner } from "./ui/spinner";

const roleName = (role: OrgRole) => (role === "owner" ? t("Owner") : role === "admin" ? t("Admin") : t("Member"));

/** Who runs the organization; everyone else is told by member or guest under the name. */
function RolePill({ role }: { role: "owner" | "admin" }) {
  const Icon = role === "owner" ? CrownIcon : ShieldIcon;
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium", role === "owner" ? "bg-primary/12 text-primary" : "bg-muted text-foreground")}>
      <Icon className="size-3" />
      <span className="phone:sr-only">{roleName(role)}</span>
    </span>
  );
}

function actionName(action: MemberAction): string {
  if (action === "share") return t("Make a member");
  if (action === "unshare") return t("Make a guest");
  if (action === "admin") return t("Make admin");
  if (action === "member") return t("Remove admin rights");
  if (action === "owner") return t("Make owner");
  if (action === "agent_writes") return t("Let their agents write channel notes");
  if (action === "agent_proposes") return t("Their agents only suggest notes");
  return action === "leave" ? t("Leave organization") : t("Remove from organization");
}

/** What the paying has to do with it: no change of role or departure ends it, only whoever pays can. */
function paying(action: MemberAction, name: string, billing: OrgBilling | null | undefined, owner: boolean): string | null {
  if (!billing?.subscription || billing.subscription.cancel_at_period_end) return null;
  if (!youPay(billing, owner)) return action === "remove" && owner ? t("If {name} pays for the plan, they go on paying until they cancel it.", { name }) : null;
  if (action === "owner") return t("You go on paying for the plan until you cancel it: Settings, under Plans.");
  return action === "leave" ? t("You pay for the plan and go on paying after you leave. Cancel it first: Settings, under Plans.") : null;
}

/** What is asked before a change that cannot be taken back from here or that costs money. `owner`: whether the person asked is the owner. */
export function warning(action: MemberAction, member: Pick<OrgMember, "name">, organization: string, billing: OrgBilling | null | undefined, owner: boolean): string | null {
  const asked = loss(action, member, organization);
  if (asked === null) return action === "share" ? memberCost(member.name, billing?.subscription ?? null) : null;
  return [asked, paying(action, member.name, billing, owner)].filter(Boolean).join(" ");
}

function loss(action: MemberAction, member: Pick<OrgMember, "name">, organization: string): string | null {
  if (action === "unshare") return t("{name} will not be able to share sessions in {organization}. Sessions they already shared stay listed but stop updating. If the link they were invited by lets people share, it stops working for everyone.", { name: member.name, organization });
  if (action === "owner") return t("{name} becomes the owner of {organization} and you become an admin. Only they can give it back.", { name: member.name, organization });
  if (action === "remove") return t("{name} loses access to {organization}. The sessions they shared there are archived. The link they were invited by stops working for everyone.", { name: member.name, organization });
  if (action === "leave") return t("You lose access to {organization}. The sessions you shared there are archived.", { organization });
  if (action === "agent_writes") return t("What {name}'s agents write goes into the context of {organization}'s channels at once, without anyone taking it in, and every agent there reads it. The organization's own context still waits for a person.", { name: member.name, organization });
  return null;
}

export function MembersDialog({ view, members, onClose, onInvite, onChanged, onLeft }: {
  view: OrganizationView;
  members: OrgMember[];
  onClose: () => void;
  onInvite: () => void;
  onChanged: () => void;
  /** This person is no longer a member. */
  onLeft: () => void;
}) {
  const { id, name } = view.organization;
  const manages = view.me.role !== "member";
  const billings = useBillings(manages ? [id] : []);
  const [billing] = billings.data;
  const question = (action: MemberAction, member: OrgMember) => warning(action, member, name, billing, view.me.role === "owner");
  const limit = view.organization.entitlements.contributor_limit;
  const full = sharingFull(view.organization, members);
  const [invites, setInvites] = useState<InviteSummary[] | null>(null);
  const [asking, setAsking] = useState<{ member: OrgMember; action: MemberAction } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const loadInvites = useCallback(async () => {
    if (!manages) return;
    try {
      setInvites(await hub().invites(id));
    } catch (error) {
      setProblem(t(reason(error)));
    }
  }, [id, manages]);
  useEffect(() => void loadInvites(), [loadInvites]);
  const [profiles, setProfiles] = useState<Record<string, Profile>>({});
  useEffect(() => {
    hub()
      .profiles(id)
      .then((found) => setProfiles(Object.fromEntries(found.map((profile) => [profile.account_id, profile]))))
      .catch(() => undefined);
  }, [id]);
  const sharing = members.filter(canShare).length;
  const order = { owner: 0, admin: 1, member: 2 } as const;
  const sorted = [...members].sort((a, b) => (a.account_id === view.me.account_id ? -1 : b.account_id === view.me.account_id ? 1 : order[a.role] - order[b.role] || a.name.localeCompare(b.name)));

  const run = async (work: () => Promise<unknown>, left = false) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      setAsking(null);
      if (left) return onLeft();
      onChanged();
      // A changed role takes away the invites it could no longer make.
      await loadInvites();
    } catch (error) {
      setProblem(t(reason(error)));
    } finally {
      setBusy(false);
    }
  };
  const apply = (member: OrgMember, action: MemberAction) => {
    if (action === "remove" || action === "leave") return void run(() => hub().removeMember(id, member.account_id), action === "leave");
    if (action === "agent_writes" || action === "agent_proposes") return void run(() => hub().updateMember(id, member.account_id, { agentWritesContext: action === "agent_writes" }));
    if (action === "share" || action === "unshare") return void run(() => hub().updateMember(id, member.account_id, { billingRole: action === "share" ? "contributor" : "guest" }));
    void run(() => hub().updateMember(id, member.account_id, { role: action }));
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {asking ? actionName(asking.action) : t("People")}
            {asking ? null : <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">{members.length}</span>}
          </DialogTitle>
          <DialogDescription>{asking ? question(asking.action, asking.member) : name}</DialogDescription>
        </DialogHeader>
        {asking ? null : (
          <DialogPanel className="flex flex-col gap-5">
            <ul className="divide-y overflow-hidden rounded-xl border bg-card/40">
              {sorted.map((member) => {
                const agentAction = agentWriteAction(view.me, member);
                const actions = agentAction === null ? memberActions(view.me, member) : [...memberActions(view.me, member), agentAction];
                const me = member.account_id === view.me.account_id;
                return (
                  <li key={member.account_id} className="group/member flex items-center gap-3 px-3 py-2.5">
                    <PersonAvatar profile={profiles[member.account_id]} account={member.account_id} name={member.name} size={36} />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                        <span className="truncate">{member.name}</span>
                        {me ? <span className="shrink-0 rounded bg-muted px-1 text-2xs font-normal text-muted-foreground">{t("You")}</span> : null}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {canShare(member) ? t("Member, shares their own sessions") : t("Guest, watches and helps")}
                        {member.agent_writes_context ? ` · ${t("agents write channel notes")}` : null}
                      </p>
                    </div>
                    {member.role === "member" ? null : <RolePill role={member.role} />}
                    {actions.length > 0 ? (
                      <Menu>
                        <MenuTrigger render={<Button size="icon-sm" variant="ghost" className="text-muted-foreground opacity-60 group-hover/member:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100" disabled={busy} />} aria-label={t("Actions for {name}", { name: member.name })}>
                          <EllipsisIcon />
                        </MenuTrigger>
                        <MenuPopup align="end" className="min-w-48">
                          {actions.map((action) => (
                            // Not offered while the hub has not said what one more member costs.
                            <MenuItem key={action} disabled={action === "share" && (full || billing === undefined)} variant={action === "remove" || action === "leave" ? "destructive" : "default"} onClick={() => (question(action, member) === null ? apply(member, action) : setAsking({ member, action }))}>
                              {actionName(action)}
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    ) : (
                      <span className="size-7 shrink-0" />
                    )}
                  </li>
                );
              })}
            </ul>
            {manages && limit !== null ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="text-muted-foreground">{t("Members")}</span>
                  <span className="font-medium tabular-nums">{t("{used} of {limit}", { used: sharing, limit })}</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className={cn("h-full rounded-full", full ? "bg-warning" : "bg-primary")} style={{ width: `${Math.min(100, (sharing / Math.max(1, limit)) * 100)}%` }} />
                </div>
              </div>
            ) : null}
            {manages ? (
              <section className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-medium text-muted-foreground">{t("Open invites")}</h3>
                  <Button size="xs" variant="ghost" onClick={onInvite}>
                    <UserPlusIcon /> {t("Invite")}
                  </Button>
                </div>
                {invites === null ? <Spinner size="sm" /> : null}
                {invites?.length === 0 ? (
                  <button type="button" onClick={onInvite} className="rounded-xl border border-dashed px-3 py-4 text-center text-xs text-muted-foreground hover:bg-muted/40 hover:text-foreground">
                    {t("No open invites. Invite someone with a link.")}
                  </button>
                ) : null}
                {invites && invites.length > 0 ? (
                  <ul className="divide-y overflow-hidden rounded-xl border bg-card/40">
                    {invites.map((invite) => (
                      <li key={invite.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                          <LinkIcon className="size-3.5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">
                            {canShare(invite) ? t("Member") : t("Guest")}
                            {invite.role === "member" ? null : <span className="font-normal text-muted-foreground"> · {roleName(invite.role)}</span>}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {t("used {uses} of {max}", { uses: invite.uses, max: invite.max_uses })} · {t("until {date}", { date: new Date(invite.expires_at).toLocaleDateString(lang()) })}
                          </p>
                        </div>
                        <Button size="xs" variant="ghost-destructive" disabled={busy} onClick={() => void run(() => hub().revokeInvite(id, invite.id))}>
                          {t("Revoke")}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : null}
            {billing === undefined && billings.error !== null ? <p role="alert" className="text-xs text-destructive-foreground">{t(reason(billings.error))}</p> : null}
            {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
          </DialogPanel>
        )}
        {asking && problem !== null ? <p role="alert" className="px-6 pb-3 text-xs text-destructive-foreground">{problem}</p> : null}
        <DialogFooter>
          {asking ? (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setAsking(null)}>
                {t("Cancel")}
              </Button>
              <Button variant={asking.action === "share" ? "default" : "destructive"} disabled={busy} onClick={() => apply(asking.member, asking.action)}>
                {busy ? <Spinner size="sm" /> : null}
                {actionName(asking.action)}
              </Button>
            </>
          ) : (
            <Button data-dialog-close variant="ghost" disabled={busy} onClick={onClose}>
              {t("Close")}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
