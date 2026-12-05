// Who is in an organization and which invites are still open. What a person may do here depends on their
// role; the hub holds the rules and refuses the rest.
import { EllipsisIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { InviteSummary, OrganizationView, OrgMember, OrgRole } from "@plural/client";
import { lang, t } from "~/i18n";
import { reason } from "~/platform";
import { canShare, hub, memberActions, sharingFull, type MemberAction } from "~/state/hub";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { Spinner } from "./ui/spinner";

const roleName = (role: OrgRole) => (role === "owner" ? t("Owner") : role === "admin" ? t("Admin") : t("Member"));

function actionName(action: MemberAction): string {
  if (action === "share") return t("Allow sharing sessions");
  if (action === "unshare") return t("Disallow sharing sessions");
  if (action === "admin") return t("Make admin");
  if (action === "member") return t("Make member");
  if (action === "owner") return t("Make owner");
  return action === "leave" ? t("Leave organization") : t("Remove from organization");
}

/** What is asked before a change that cannot be taken back from here. */
function warning(action: MemberAction, member: OrgMember, organization: string): string | null {
  if (action === "unshare") return t("{name} will not be able to share rooms in {organization}. Rooms they already shared stay listed but stop updating.", { name: member.name, organization });
  if (action === "owner") return t("{name} becomes the owner of {organization} and you become an admin. Only they can give it back.", { name: member.name, organization });
  if (action === "remove") return t("{name} loses access to {organization}. The rooms they shared there are archived.", { name: member.name, organization });
  if (action === "leave") return t("You lose access to {organization}. The rooms you shared there are archived.", { organization });
  return null;
}

export function MembersDialog({ view, members, onClose, onChanged, onLeft }: {
  view: OrganizationView;
  members: OrgMember[];
  onClose: () => void;
  onChanged: () => void;
  /** This person is no longer a member. */
  onLeft: () => void;
}) {
  const { id, name } = view.organization;
  const manages = view.me.role !== "member";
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
      setProblem(reason(error));
    }
  }, [id, manages]);
  useEffect(() => void loadInvites(), [loadInvites]);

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
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  const apply = (member: OrgMember, action: MemberAction) => {
    if (action === "remove" || action === "leave") return void run(() => hub().removeMember(id, member.account_id), action === "leave");
    if (action === "share" || action === "unshare") return void run(() => hub().updateMember(id, member.account_id, { billingRole: action === "share" ? "contributor" : "guest" }));
    void run(() => hub().updateMember(id, member.account_id, { role: action }));
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{asking ? actionName(asking.action) : t("Members")}</DialogTitle>
          <DialogDescription>{asking ? warning(asking.action, asking.member, name) : name}</DialogDescription>
        </DialogHeader>
        {asking ? null : (
          <DialogPanel className="flex flex-col gap-4">
            <ul className="flex flex-col gap-1">
              {members.map((member) => {
                const actions = memberActions(view.me, member);
                return (
                  <li key={member.account_id} className="flex h-8 items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 truncate">
                      {member.name}
                      {member.account_id === view.me.account_id ? <span className="text-muted-foreground"> · {t("You")}</span> : null}
                    </span>
                    {canShare(member) ? <Badge variant="outline">{t("Can share")}</Badge> : null}
                    <Badge variant="outline">{roleName(member.role)}</Badge>
                    {actions.length > 0 ? (
                      <Menu>
                        <MenuTrigger render={<Button size="icon-xs" variant="ghost" disabled={busy} />} aria-label={t("Actions for {name}", { name: member.name })}>
                          <EllipsisIcon />
                        </MenuTrigger>
                        <MenuPopup align="end" className="min-w-48">
                          {actions.map((action) => (
                            <MenuItem key={action} disabled={action === "share" && full} variant={action === "remove" || action === "leave" ? "destructive" : "default"} onClick={() => (warning(action, member, name) === null ? apply(member, action) : setAsking({ member, action }))}>
                              {actionName(action)}
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    ) : (
                      <span className="size-6 shrink-0" />
                    )}
                  </li>
                );
              })}
            </ul>
            {manages && limit !== null ? <p className="text-xs text-muted-foreground">{t("{used} of {limit} people can share sessions", { used: members.filter(canShare).length, limit })}</p> : null}
            {manages ? (
              <section className="flex flex-col gap-1">
                <h3 className="text-xs font-medium text-muted-foreground">{t("Open invites")}</h3>
                {invites === null ? <Spinner size="sm" /> : null}
                {invites?.length === 0 ? <p className="text-xs text-muted-foreground">{t("No open invites")}</p> : null}
                {invites?.map((invite) => (
                  <div key={invite.id} className="flex h-8 items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 truncate">
                      {roleName(invite.role)}
                      <span className="text-muted-foreground">
                        {canShare(invite) ? ` · ${t("Can share")}` : null}
                        {" · "}
                        {t("used {uses} of {max}", { uses: invite.uses, max: invite.max_uses })}
                        {" · "}
                        {t("until {date}", { date: new Date(invite.expires_at).toLocaleDateString(lang()) })}
                      </span>
                    </span>
                    <Button size="xs" variant="ghost-destructive" disabled={busy} onClick={() => void run(() => hub().revokeInvite(id, invite.id))}>
                      {t("Revoke")}
                    </Button>
                  </div>
                ))}
              </section>
            ) : null}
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
              <Button variant="destructive" disabled={busy} onClick={() => apply(asking.member, asking.action)}>
                {busy ? <Spinner size="sm" /> : null}
                {actionName(asking.action)}
              </Button>
            </>
          ) : (
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t("Close")}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
