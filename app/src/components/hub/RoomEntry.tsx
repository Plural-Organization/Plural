// Private rooms (plan stage 2): asking the owner to come in, and the owner deciding who may.
import { CheckIcon, EyeOffIcon, LockIcon, UserPlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { OrgMember, RoomEntryRequest, SharedRoom } from "@plural/client";
import { t } from "~/i18n";
import { reason } from "~/platform";
import { hub } from "~/state/hub";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { PersonAvatar } from "./people";

/** A member asks the owner of a private room to let them in, with a word on why. */
export function AskIn({ room, ownerName, onClose }: { room: SharedRoom; ownerName: string; onClose: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await hub().askToEnter(room.channel_id, room.id, note.trim() || undefined);
      onClose();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LockIcon className="size-4 text-muted-foreground" /> {room.title ?? t("New session")}
          </DialogTitle>
          <DialogDescription>{t("This session is private. {owner} decides who comes in; they get your request right away.", { owner: ownerName })}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Textarea rows={3} maxLength={300} autoFocus value={note} placeholder={t("Why you want in, if it helps (optional)")} onChange={(event) => setNote(event.target.value)} />
          {problem !== null ? <p role="alert" className="mt-2 text-xs text-destructive-foreground">{problem}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button disabled={busy} onClick={() => void send()}>
            {busy ? <Spinner size="sm" /> : null} {t("Ask to join")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** The owner's view of a private room's door: who asks, who may come in, and letting more in. */
export function RoomPeople({ room, members, entries, me, onChanged, onClose }: { room: SharedRoom; members: OrgMember[]; entries: RoomEntryRequest[]; me: string; onChanged: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [allowed, setAllowed] = useState<readonly string[]>(room.allowed);
  const asking = entries.filter((entry) => entry.room_id === room.id && entry.account_id !== me);
  const name = (account: string) => members.find((member) => member.account_id === account)?.name ?? account;
  const others = members.filter((member) => member.account_id !== me && !allowed.includes(member.account_id));
  const act = async (account: string, yes: boolean) => {
    setBusy(account);
    setProblem(null);
    try {
      const api = hub();
      const after = yes ? await api.letIn(room.channel_id, room.id, account) : await api.keepOut(room.channel_id, room.id, account);
      setAllowed(after.allowed);
      onChanged();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(null);
    }
  };
  const row = (account: string, extra: React.ReactNode, actions: React.ReactNode) => (
    <li key={account} className="flex items-center gap-3 py-2">
      <PersonAvatar profile={undefined} account={account} name={name(account)} size={28} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{name(account)}</p>
        {extra}
      </div>
      {busy === account ? <Spinner size="sm" /> : actions}
    </li>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {room.visibility === "hidden" ? <EyeOffIcon className="size-4 text-muted-foreground" /> : <LockIcon className="size-4 text-muted-foreground" />} {t("Who may join")}
          </DialogTitle>
          <DialogDescription>{room.visibility === "hidden" ? t("Only the people here know this session exists, admins included. Someone you remove is put out at the host's next check.") : t("Everyone in the channel sees this session, but only the people here can open it. Someone you remove is put out at the host's next check.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          {asking.length > 0 ? (
            <section>
              <h3 className="text-xs font-medium text-muted-foreground">{t("Asking to join")}</h3>
              <ul className="divide-y">
                {asking.map((entry) =>
                  row(
                    entry.account_id,
                    entry.note ? <p className="line-clamp-2 text-xs text-muted-foreground">“{entry.note}”</p> : null,
                    <div className="flex gap-1">
                      <Button size="sm" onClick={() => void act(entry.account_id, true)}>
                        <CheckIcon /> {t("Let in")}
                      </Button>
                      <Button size="icon-sm" variant="ghost" aria-label={t("Decline")} title={t("Decline")} onClick={() => void act(entry.account_id, false)}>
                        <XIcon />
                      </Button>
                    </div>,
                  ),
                )}
              </ul>
            </section>
          ) : null}
          <section>
            <div className="flex items-center">
              <h3 className="flex-1 text-xs font-medium text-muted-foreground">{t("May join")}</h3>
              <Menu>
                <MenuTrigger render={<Button size="xs" variant="outline" disabled={others.length === 0} />}>
                  <UserPlusIcon /> {t("Add people")}
                </MenuTrigger>
                <MenuPopup align="end" className="max-h-72 min-w-56 overflow-y-auto">
                  {others.map((member) => (
                    <MenuItem key={member.account_id} onClick={() => void act(member.account_id, true)}>
                      <PersonAvatar profile={undefined} account={member.account_id} name={member.name} size={20} /> {member.name}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            </div>
            <ul className="divide-y">
              {row(me, <p className="text-xs text-muted-foreground">{t("Owner")}</p>, null)}
              {allowed.map((account) =>
                row(
                  account,
                  null,
                  <Button size="sm" variant="ghost" onClick={() => void act(account, false)}>
                    {t("Remove")}
                  </Button>,
                ),
              )}
            </ul>
          </section>
          {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("Done")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
