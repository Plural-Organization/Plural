// What colleagues sent, and what to do with each (ADR 0026). Nothing runs until the person picks a session.
import { useEffect, useState } from "react";
import type { HubInboxItem, InboxChoice, OrgMember } from "@plural/client";
import { t } from "~/i18n";
import { reason } from "~/platform";
import { hub, type Inbox } from "~/state/hub";
import { startItem, waitingItems } from "~/state/inbox";
import { sendTo, type Card } from "~/state/mission";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { PersonAvatar } from "./people";

const KIND = { message: "Message", ask: "Question", task: "Task", review: "Review" } as const;
const once = () => crypto.randomUUID();

function tomorrowMorning(): Date {
  const at = new Date();
  at.setDate(at.getDate() + 1);
  at.setHours(9, 0, 0, 0);
  return at;
}

export function InboxDialog({ inbox, sessions, onChanged, onClose }: { inbox: Inbox; sessions: Card[]; onChanged: () => void; onClose: () => void }) {
  const items = waitingItems(inbox.items, Date.now());
  const unseen = items.filter((item) => item.state === "new").map((item) => item.id).join(",");
  // Looking at the inbox is seeing what is in it; it starts nothing.
  useEffect(() => {
    if (unseen === "") return;
    void Promise.allSettled(unseen.split(",").map((id) => hub().actOnInboxItem(id, { verb: "seen" }, once()))).then(onChanged);
  }, [unseen]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("Inbox")}</DialogTitle>
          <DialogDescription>{t("What colleagues sent you. Their work runs only when you start it, and every change still asks you.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          {items.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{t("Nothing waiting for you")}</p> : null}
          {items.map((item) => (
            <InboxCard key={item.id} item={item} members={inbox.members[item.organization_id] ?? []} sessions={sessions} onChanged={onChanged} />
          ))}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

type Writing = "answer" | "decline" | "done";
const WRITE_LABEL = { answer: "Your answer", decline: "Why not (optional)", done: "What came of it (optional)" } as const;

function InboxCard({ item, members, sessions, onChanged }: { item: HubInboxItem; members: OrgMember[]; sessions: Card[]; onChanged: () => void }) {
  const [writing, setWriting] = useState<Writing | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const from = members.find((member) => member.account_id === item.from_account)?.name ?? item.from_account;
  const others = members.filter((member) => member.account_id !== item.to_account && member.account_id !== item.from_account);
  const work = item.kind !== "message";

  const run = async (does: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await does();
      setWriting(null);
      setText("");
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const act = (choice: InboxChoice) => run(() => hub().actOnInboxItem(item.id, choice, once()));
  const start = (session: Card, delivery: "follow_up" | "steer") =>
    run(async () => {
      await startItem(item, from, delivery, () => hub().actOnInboxItem(item.id, { verb: "accept" }, once()), (command) => sendTo(session.room, command));
      setStarted(session.title);
    });

  return (
    <article className="rounded-xl border bg-card p-3">
      <header className="flex items-center gap-2 text-xs text-muted-foreground">
        <PersonAvatar profile={undefined} account={item.from_account} name={from} size={20} />
        <span className="font-medium text-foreground">{from}</span>
        <span>{t(KIND[item.kind])}</span>
        <time className="ms-auto" dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>
      </header>
      <p className="mt-2 max-h-48 overflow-y-auto text-sm break-words whitespace-pre-wrap">{item.text}</p>
      {item.attachments?.map((attachment, index) => (
        <blockquote key={index} className="mt-2 max-h-24 overflow-y-auto border-s-2 ps-2 text-xs break-words whitespace-pre-wrap text-muted-foreground">
          {attachment.type === "branch" ? `${attachment.repo} · ${attachment.branch}` : attachment.type === "room" ? t("A shared session of theirs") : attachment.text}
        </blockquote>
      ))}
      {item.state === "accepted" ? <p className="mt-2 text-xs text-muted-foreground">{started ? t("Started in {title}", { title: started }) : t("In work")}</p> : null}
      {problem !== null ? <p role="alert" className="mt-2 rounded-lg bg-error-surface px-2 py-1.5 text-2xs text-destructive-foreground">{problem}</p> : null}
      {writing !== null ? (
        <div className="mt-2 flex flex-col gap-2">
          <Textarea autoFocus value={text} maxLength={8000} aria-label={t(WRITE_LABEL[writing])} placeholder={t(WRITE_LABEL[writing])} onChange={(event) => setText(event.target.value)} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setWriting(null)}>{t("Cancel")}</Button>
            <Button size="sm" disabled={busy || (writing === "answer" && text.trim() === "")} onClick={() => void act({ verb: writing, ...(text.trim() === "" ? {} : { text: text.trim() }) })}>{t("Send")}</Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {work ? (
            <Menu>
              <MenuTrigger render={<Button size="sm" disabled={busy} />}>{t("Start in a session")}</MenuTrigger>
              <MenuPopup align="start" className="min-w-64">
                {sessions.length === 0 ? <MenuItem disabled>{t("Open a session of yours first")}</MenuItem> : null}
                {sessions.flatMap((session) =>
                  session.status === "idle"
                    ? [<MenuItem key={session.room} onClick={() => void start(session, "follow_up")}>{`${session.title} · ${session.place}`}</MenuItem>]
                    : [
                        <MenuItem key={session.room} onClick={() => void start(session, "follow_up")}>{t("{title}: after the current run", { title: session.title })}</MenuItem>,
                        <MenuItem key={`${session.room}:now`} onClick={() => void start(session, "steer")}>{t("{title}: now", { title: session.title })}</MenuItem>,
                      ],
                )}
              </MenuPopup>
            </Menu>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => void act({ verb: "done" })}>{t("Got it")}</Button>
          )}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setWriting("answer")}>{t("Answer")}</Button>
          {item.state === "accepted" ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setWriting("done")}>{t("Done")}</Button>
          ) : (
            <>
              <Menu>
                <MenuTrigger render={<Button size="sm" variant="ghost" disabled={busy} />}>{t("Later")}</MenuTrigger>
                <MenuPopup align="start">
                  <MenuItem onClick={() => void act({ verb: "snooze", snoozeUntil: new Date(Date.now() + 3 * 3_600_000).toISOString() })}>{t("In 3 hours")}</MenuItem>
                  <MenuItem onClick={() => void act({ verb: "snooze", snoozeUntil: tomorrowMorning().toISOString() })}>{t("Tomorrow morning")}</MenuItem>
                </MenuPopup>
              </Menu>
              {work && others.length > 0 ? (
                <Menu>
                  <MenuTrigger render={<Button size="sm" variant="ghost" disabled={busy} />}>{t("Pass on")}</MenuTrigger>
                  <MenuPopup align="start" className="max-h-64">
                    {others.map((member) => (
                      <MenuItem key={member.account_id} onClick={() => void act({ verb: "pass_on", passToAccount: member.account_id })}>{member.name}</MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
              ) : null}
              {work ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => setWriting("decline")}>{t("Decline")}</Button> : null}
            </>
          )}
        </div>
      )}
    </article>
  );
}
