// Direct messages (plan stage 2): one person with another, or a small group, outside the
// channels. Only its members know a conversation exists; admins do not read it.
import { CheckIcon, ChevronRightIcon, HashIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useMemo, useState } from "react";
import type { Conversation, HubChannel, OrgMember } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { hub } from "~/state/hub";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { PersonAvatar } from "./people";

/** What a conversation is called for this reader: its group name, or the others' names. */
export function conversationName(conversation: Conversation, me: string, nameOf: (account: string) => string): string {
  if (conversation.title) return conversation.title;
  const others = conversation.members.filter((account) => account !== me);
  return others.map(nameOf).join(", ") || t("Just you");
}

/** One or two faces for a conversation: the other person, or the first two others. */
export function ConversationFace({ conversation, me, nameOf, size = 20 }: { conversation: Conversation; me: string; nameOf: (account: string) => string; size?: number }) {
  const others = conversation.members.filter((account) => account !== me);
  if (others.length <= 1) {
    const other = others[0] ?? me;
    return <PersonAvatar profile={undefined} account={other} name={nameOf(other)} size={size} />;
  }
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      <span className="absolute start-0 top-0">
        <PersonAvatar profile={undefined} account={others[0]!} name={nameOf(others[0]!)} size={Math.round(size * 0.72)} />
      </span>
      <span className="absolute end-0 bottom-0 rounded-full ring-2 ring-sidebar">
        <PersonAvatar profile={undefined} account={others[1]!} name={nameOf(others[1]!)} size={Math.round(size * 0.72)} />
      </span>
    </span>
  );
}

/** The sidebar's "Direct messages", under the channels. */
export function DirectList({ conversations, me, nameOf, active, unread, folded, onFold, onOpen, onNew }: {
  conversations: Conversation[];
  me: string;
  nameOf: (account: string) => string;
  active: string | null;
  unread: Record<string, true>;
  folded: boolean;
  onFold: () => void;
  onOpen: (conversation: string) => void;
  onNew: () => void;
}) {
  return (
    <section aria-labelledby="direct-messages" className="group/dms mt-3 border-t border-sidebar-border pt-3">
      <div className="flex items-center ps-2.5 pe-1 pb-1">
        <button type="button" id="direct-messages" aria-expanded={!folded} onClick={onFold} className="flex min-w-0 flex-1 items-center gap-1 rounded-sm text-start text-xs font-medium text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring">
          {t("Direct messages")}
          <ChevronRightIcon className={cn("size-3 opacity-0 transition-[transform,opacity] group-hover/dms:opacity-100 motion-reduce:transition-none", !folded && "rotate-90", folded && "opacity-100")} />
        </button>
        <Button size="icon-xs" variant="ghost" title={t("New message")} aria-label={t("New message")} onClick={onNew}>
          <PlusIcon />
        </Button>
      </div>
      {folded ? null : conversations.length === 0 ? (
        <button type="button" onClick={onNew} className="w-full rounded-md px-2.5 py-1 text-start text-xs text-sidebar-muted-foreground hover:text-sidebar-foreground">
          {t("Write to someone in the organization")}
        </button>
      ) : (
        <div className="flex flex-col gap-px">
          {conversations.map((conversation) => {
            const name = conversationName(conversation, me, nameOf);
            const fresh = unread[conversation.id] === true;
            return (
              <button
                key={conversation.id}
                type="button"
                data-nav
                data-unread={fresh || undefined}
                data-active={active === conversation.id || undefined}
                onClick={() => onOpen(conversation.id)}
                className="flex h-8 w-full min-w-0 items-center gap-2 phone:h-12 phone:text-base rounded-md px-2 text-start text-sm text-sidebar-foreground/80 hover:bg-sidebar-row-hover data-active:bg-sidebar-row-selected data-active:text-sidebar-foreground"
              >
                <ConversationFace conversation={conversation} me={me} nameOf={nameOf} />
                <span className={cn("min-w-0 flex-1 truncate", fresh && "font-semibold text-sidebar-foreground")}>{name}</span>
                {conversation.members.length > 2 ? <span className="shrink-0 text-2xs tabular-nums text-sidebar-muted-foreground">{conversation.members.length}</span> : null}
                {fresh ? <span aria-label={t("Unread")} className="size-2 shrink-0 rounded-full bg-foreground" /> : null}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Picks who to write to: one person, or up to eight for a group with a name. */
export function NewMessage({ organization, members, me, onStarted, onClose }: { organization: string; members: OrgMember[]; me: string; onStarted: (conversation: Conversation) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const others = useMemo(() => members.filter((member) => member.account_id !== me && member.name.toLowerCase().includes(query.trim().toLowerCase())), [members, me, query]);
  const toggle = (account: string) => setPicked((now) => (now.includes(account) ? now.filter((item) => item !== account) : now.length >= 8 ? now : [...now, account]));
  const start = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onStarted(await hub().startConversation(organization, picked, picked.length > 1 ? title.trim() || undefined : undefined));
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
          <DialogTitle>{t("New message")}</DialogTitle>
          <DialogDescription>{t("Only the people in a conversation see it, admins included. Pick one person, or a few for a group.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          <label className="relative block">
            <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input autoFocus className="ps-8" value={query} placeholder={t("Find a person")} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <ul className="-mx-2 max-h-64 overflow-y-auto">
            {others.map((member) => {
              const on = picked.includes(member.account_id);
              return (
                <li key={member.account_id}>
                  <button type="button" aria-pressed={on} onClick={() => toggle(member.account_id)} className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-muted aria-pressed:bg-muted">
                    <PersonAvatar profile={undefined} account={member.account_id} name={member.name} size={28} />
                    <span className="min-w-0 flex-1 truncate">{member.name}</span>
                    <span className={cn("flex size-5 items-center justify-center rounded-md border", on && "border-primary bg-primary text-primary-foreground")}>{on ? <CheckIcon className="size-3.5" /> : null}</span>
                  </button>
                </li>
              );
            })}
            {others.length === 0 ? <li className="px-2 py-3 text-sm text-muted-foreground">{t("Nobody by that name")}</li> : null}
          </ul>
          {picked.length > 1 ? <Input maxLength={80} value={title} placeholder={t("Group name (optional)")} onChange={(event) => setTitle(event.target.value)} /> : null}
          {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button disabled={busy || picked.length === 0} onClick={() => void start()}>
            {busy ? <Spinner size="sm" /> : null} {picked.length > 1 ? t("Start group") : t("Write")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** A message from a conversation goes to a channel's context only when its sender picks one. */
export function ContextTarget({ channels, onPick, onClose }: { channels: HubChannel[]; onPick: (channel: string) => void; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("Save to which channel's pages?")}</DialogTitle>
          <DialogDescription>{t("The page shows to everyone in that channel. The rest of this conversation stays private.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="-mx-2 flex flex-col gap-px">
            {channels
              .filter((channel) => channel.archived_at == null)
              .map((channel) => (
                <li key={channel.id}>
                  <button type="button" onClick={() => onPick(channel.id)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-muted">
                    <HashIcon className="size-4 text-muted-foreground" /> {channel.name}
                  </button>
                </li>
              ))}
          </ul>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
