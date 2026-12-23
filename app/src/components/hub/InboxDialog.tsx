// One thing a colleague sent, and what to do with it (ADR 0026), in a panel at the side. Nothing runs until the person picks a session.
import { useEffect, useState } from "react";
import { XIcon } from "lucide-react";
import type { HubInboxItem, InboxChoice, JoinLink, OrgMember } from "@plural/client";
import { lang, t } from "~/i18n";
import { reason } from "~/platform";
import { hub, type Inbox } from "~/state/hub";
import { isAnswer, startCommand, startItem, waitingItems, waitingOn } from "~/state/inbox";
import { dropDraft, keepDraft, useDraft } from "~/state/inboxDrafts";
import { draftIn, sendOnce } from "~/state/inboxRun";
import { setRule, useInboxRules } from "~/state/inboxRules";
import { linkOf, sendTo, type Card } from "~/state/mission";
import { Button } from "../ui/button";
import { DialogSheet } from "../ui/dialog";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { PersonAvatar } from "./people";

const KIND = { message: "Message", ask: "Question", task: "Task", review: "Review", handoff: "Handoff" } as const;
const once = () => crypto.randomUUID();

function tomorrowMorning(): Date {
  const at = new Date();
  at.setDate(at.getDate() + 1);
  at.setHours(9, 0, 0, 0);
  return at;
}

/** What the card may do beyond the sessions already open: begin one in a folder, with the person's say. */
export interface NewSession {
  folders: string[];
  /** Starts a private session in the folder; it never ends another one to make room. */
  start: (folder: string) => Promise<{ room: string; link: JoinLink; title: string }>;
  pick: () => Promise<string | null>;
  open: (room: string) => void;
}

/** One colleague's item, opened from the title bar's Work tab in a panel at the side, with the rules for senders below. */
export function InboxPanel({ inbox, id, sessions, fresh, onChanged, onClose }: { inbox: Inbox; /** Null shows the rules alone. */ id: string | null; sessions: Card[]; fresh: NewSession; onChanged: () => void; onClose: () => void }) {
  const item = waitingItems(inbox.items, Date.now()).find((found) => found.id === id);
  // Opening an item is seeing it; it starts nothing.
  useEffect(() => {
    if (item?.state !== "new") return;
    void hub().actOnInboxItem(item.id, { verb: "seen" }, once()).then(onChanged, () => undefined);
  }, [item?.id, item?.state]);
  return (
    <DialogSheet
      onClose={onClose}
      label={t("Inbox")}
      layout="fixed inset-0 z-50 flex items-start justify-end pt-12 pe-2 pb-2 phone:items-end phone:p-0"
      scrim="fixed inset-0 z-50 bg-black/20 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0"
      className="dialog-glass flex max-h-full w-[min(26rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)] transition-[translate,opacity] duration-200 data-ending-style:-translate-y-2 data-ending-style:opacity-0 data-starting-style:-translate-y-2 data-starting-style:opacity-0 motion-reduce:transition-none phone:max-h-[85dvh] phone:w-full phone:rounded-b-none"
    >
      <header className="flex items-start gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{t("Inbox")}</h2>
          <p className="text-2xs text-muted-foreground">{t("What colleagues sent you. Their work runs only when you start it, and every change still asks you.")}</p>
        </div>
        <Button size="icon-xs" variant="ghost" aria-label={t("Close")} title={t("Close")} onClick={onClose}>
          <XIcon />
        </Button>
      </header>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-3">
        {id === null ? null : item === undefined ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("This is handled. Nothing else waits here.")}</p>
        ) : (
          <InboxCard key={item.id} item={item} members={inbox.members[item.organization_id] ?? []} sessions={sessions} fresh={fresh} onChanged={onChanged} />
        )}
        {inbox.sent === null ? null : <WaitingOn sent={waitingOn(inbox.sent)} inbox={inbox} onChanged={onChanged} />}
        <Rules inbox={inbox} />
      </div>
    </DialogSheet>
  );
}

const FOLLOW_STATE = { new: "not seen yet", seen: "seen", snoozed: "seen", accepted: "in work" } as const;

/** What the person sent and still waits on, with the way to take it back while nobody has started it. */
function WaitingOn({ sent, inbox, onChanged }: { sent: HubInboxItem[]; inbox: Inbox; onChanged: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  if (sent.length === 0) return null;
  const nameOf = (item: HubInboxItem) => (inbox.members[item.organization_id] ?? []).find((member) => member.account_id === item.to_account)?.name ?? item.to_account;
  const withdraw = (item: HubInboxItem) => {
    setProblem(null);
    void hub().actOnInboxItem(item.id, { verb: "withdraw" }, once()).catch((error: unknown) => setProblem(reason(error))).finally(onChanged);
  };
  return (
    <section className="border-t pt-3">
      <h3 className="text-xs font-medium text-muted-foreground">{t("Waiting on colleagues")}</h3>
      {problem !== null ? <p role="alert" className="mt-1 text-2xs text-destructive-foreground">{problem}</p> : null}
      <ul className="mt-1 flex flex-col gap-1">
        {sent.map((item) => (
          <li key={item.id} className="flex items-center gap-2 text-sm">
            <span className="shrink-0 font-medium">{nameOf(item)}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{t(KIND[item.kind])} · {t(FOLLOW_STATE[item.state as keyof typeof FOLLOW_STATE] ?? item.state)}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground" title={item.text}>{item.text}</span>
            {item.state === "new" || item.state === "seen" ? <Button size="xs" variant="ghost" onClick={() => withdraw(item)}>{t("Withdraw")}</Button> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The rules for senders, each one to take away. They apply to questions only, and only to what comes after. */
function Rules({ inbox }: { inbox: Inbox }) {
  const rules = useInboxRules();
  if (rules.length === 0) return null;
  const nameOf = (account: string) =>
    Object.values(inbox.members).flat().find((member) => member.account_id === account)?.name ?? account;
  return (
    <section className="border-t pt-3">
      <h3 className="text-xs font-medium text-muted-foreground">{t("Your rules for questions")}</h3>
      <ul className="mt-1 flex flex-col gap-1">
        {rules.map((rule) => (
          <li key={rule.account} className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0 truncate">
              {nameOf(rule.account)} · {rule.does === "queue" ? t("goes to my session's queue") : t("my agent reads and drafts a reply")}
            </span>
            <Button size="xs" variant="ghost" onClick={() => setRule(rule.account, null)}>{t("Remove")}</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Writing = "answer" | "decline" | "done";
const WRITE_LABEL = { answer: "Your answer", decline: "Why not (optional)", done: "What came of it (optional)" } as const;

function folderLabel(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;
}

/** The folders a session may begin in, and the way to pick another. */
function FolderItems({ fresh, onFolder }: { fresh: NewSession; onFolder: (folder: string) => void }) {
  return (
    <>
      {fresh.folders.map((folder) => (
        <MenuItem key={folder} onClick={() => onFolder(folder)}>{folderLabel(folder)}</MenuItem>
      ))}
      <MenuItem
        onClick={() =>
          void fresh.pick().then((folder) => {
            if (folder !== null) onFolder(folder);
          })
        }
      >
        {t("Choose a folder…")}
      </MenuItem>
    </>
  );
}

function InboxCard({ item, members, sessions, fresh, onChanged }: { item: HubInboxItem; members: OrgMember[]; sessions: Card[]; fresh: NewSession; onChanged: () => void }) {
  const [writing, setWriting] = useState<Writing | null>(null);
  const [text, setText] = useState("");
  const [drafting, setDrafting] = useState<AbortController | null>(null);
  const draft = useDraft(item.id);
  const rule = useInboxRules().find((found) => found.account === item.from_account);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const from = members.find((member) => member.account_id === item.from_account)?.name ?? item.from_account;
  const others = members.filter((member) => member.account_id !== item.to_account && member.account_id !== item.from_account);
  const work = item.kind !== "message";
  // A handoff asks for the state of this person's own work: their agent writing it up comes first.
  const handoff = item.kind === "handoff";
  // Shown with the draft and over the editor it opens in: what to check before sending stays in sight.
  const draftNote = handoff
    ? t("Handoff written by your agent. Check that the branch is pushed; nothing is sent until you send it.")
    : t("Draft reply from your agent. Nothing is sent until you send it.");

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
  const act = (choice: InboxChoice) =>
    run(async () => {
      await hub().actOnInboxItem(item.id, choice, once());
      // What was drafted is for the answer it was drafted for, and for no other.
      if (choice.verb !== "seen") dropDraft(item.id);
    });
  const start = (session: Card, delivery: "follow_up" | "steer") =>
    run(async () => {
      await startItem(item, from, delivery, () => hub().actOnInboxItem(item.id, { verb: "accept" }, once()), (command) => sendTo(session.room, command));
      setStarted(session.title);
    });

  const startNew = (folder: string) =>
    run(async () => {
      const made = await fresh.start(folder);
      await startItem(item, from, "follow_up", () => hub().actOnInboxItem(item.id, { verb: "accept" }, once()), (command) => sendOnce(made.link, "inbox", command));
      setStarted(made.title);
      fresh.open(made.room);
    });
  // The person's own agent reads in a session that is not running, and writes the reply; sending it is theirs to do.
  const draftWith = async (find: () => Promise<JoinLink>) => {
    const stop = new AbortController();
    setDrafting(stop);
    setProblem(null);
    try {
      const reply = await draftIn(await find(), "inbox", startCommand(item, from, "follow_up", "draft"), stop.signal);
      keepDraft(item.id, reply);
      setText(reply);
      setWriting("answer");
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setDrafting(null);
    }
  };
  const draftInOpen = (session: Card) =>
    draftWith(async () => {
      const link = linkOf(session.room);
      if (link === null) throw new Error(t("That session cannot be reached now."));
      return link;
    });
  // An answer from a colleague goes on in a session only when the person says so; then it is dealt with.
  // The card is gone once the answer is dealt with, so the session it went to is opened: the person sees where.
  const continueWith = (session: Card) =>
    run(async () => {
      await sendTo(session.room, startCommand(item, from, "follow_up"));
      await hub().actOnInboxItem(item.id, { verb: "done" }, once());
      setStarted(session.title);
      fresh.open(session.room);
    });
  const continueNew = (folder: string) =>
    run(async () => {
      const made = await fresh.start(folder);
      await sendOnce(made.link, "inbox", startCommand(item, from, "follow_up"));
      await hub().actOnInboxItem(item.id, { verb: "done" }, once());
      setStarted(made.title);
      fresh.open(made.room);
    });
  const draftInNew = (folder: string) => draftWith(async () => (await fresh.start(folder)).link);
  const reachable = sessions.filter((session) => linkOf(session.room) !== null);
  // A running session takes an answer as a follow-up; a draft needs one that is not running.
  const idle = reachable.filter((session) => session.status === "idle");
  const sessionLabel = (session: Card) => `${session.title} · ${session.place}`;
  // The read-only draft: a reply, or for a handoff the state of the work, written by the person's own agent.
  const draftMenu = (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant={handoff ? "default" : "outline"} disabled={busy || drafting !== null} />}>{handoff ? t("Write the handoff") : t("Check and answer")}</MenuTrigger>
      <MenuPopup align="start" className="min-w-64">
        <MenuGroup>
          <MenuGroupLabel>{handoff ? t("Pick the session with the work. Your agent only reads, then writes what is done and left") : t("Your agent only reads, then drafts a reply")}</MenuGroupLabel>
          {idle.length === 0 ? <MenuItem disabled>{t("No idle session of yours is open")}</MenuItem> : null}
          {idle.map((session) => (
            <MenuItem key={session.room} onClick={() => void draftInOpen(session)}>{sessionLabel(session)}</MenuItem>
          ))}
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{t("In a new session")}</MenuGroupLabel>
          <FolderItems fresh={fresh} onFolder={(folder) => void draftInNew(folder)} />
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );

  return (
    <article className="rounded-lg border bg-card p-2.5">
      <header className="flex items-center gap-2 text-xs text-muted-foreground">
        <PersonAvatar profile={undefined} account={item.from_account} name={from} size={20} />
        <span className="font-medium text-foreground">{from}</span>
        <span>{isAnswer(item) ? t("Answer") : t(KIND[item.kind])}</span>
        <time className="ms-auto" dateTime={item.created_at}>{new Date(item.created_at).toLocaleString(lang(), { dateStyle: "short", timeStyle: "short" })}</time>
      </header>
      <p className="mt-2 max-h-48 overflow-y-auto text-sm break-words whitespace-pre-wrap">{item.text}</p>
      {item.attachments?.map((attachment, index) => (
        <blockquote key={index} className="mt-2 max-h-24 overflow-y-auto border-s-2 ps-2 text-xs break-words whitespace-pre-wrap text-muted-foreground">
          {attachment.type === "branch" ? `${attachment.repo} · ${attachment.branch}` : attachment.type === "room" ? t("A shared session of theirs") : attachment.text}
        </blockquote>
      ))}
      {item.state === "accepted" ? <p className="mt-2 text-xs text-muted-foreground">{started ? t("Started in {title}", { title: started }) : t("In work")}</p> : null}
      {drafting !== null ? (
        <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          {handoff ? t("Your agent is reading the session and the repository, and changes nothing. The handoff will appear here.") : t("Your agent is reading, and changes nothing. A draft reply will appear here.")}
          <Button size="xs" variant="ghost" onClick={() => drafting.abort()}>{t("Stop")}</Button>
        </p>
      ) : null}
      {draft !== null && writing === null ? (
        <div className="mt-2 rounded-lg border border-dashed p-2">
          <p className="text-2xs text-muted-foreground">{draftNote}</p>
          <p className="mt-1 max-h-32 overflow-y-auto text-sm break-words whitespace-pre-wrap">{draft}</p>
          <Button size="xs" className="mt-2" disabled={busy} onClick={() => { setText(draft); setWriting("answer"); }}>{t("Edit and send")}</Button>
        </div>
      ) : null}
      {problem !== null ? <p role="alert" className="mt-2 rounded-lg bg-error-surface px-2 py-1.5 text-2xs text-destructive-foreground">{problem}</p> : null}
      {writing !== null ? (
        <div className="mt-2 flex flex-col gap-2">
          {writing === "answer" && draft !== null ? <p className="text-2xs text-muted-foreground">{draftNote}</p> : null}
            <Textarea autoFocus value={text} maxLength={8000} aria-label={t(WRITE_LABEL[writing])} placeholder={t(WRITE_LABEL[writing])} onChange={(event) => setText(event.target.value)} />
          <div className="flex justify-end gap-2">
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setWriting(null)}>{t("Cancel")}</Button>
            <Button size="xs" disabled={busy || (writing === "answer" && text.trim() === "")} onClick={() => void act({ verb: writing, ...(text.trim() === "" ? {} : { text: text.trim() }) })}>{t("Send")}</Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {handoff ? draftMenu : null}
          {work ? (
            <Menu>
              <MenuTrigger render={<Button size="xs" variant={handoff ? "outline" : "default"} disabled={busy} />}>{t("Start in a session")}</MenuTrigger>
              <MenuPopup align="start" className="min-w-64">
                {sessions.length === 0 ? <MenuItem disabled>{t("No session of yours is open")}</MenuItem> : null}
                {sessions.flatMap((session) =>
                  session.status === "idle"
                    ? [<MenuItem key={session.room} onClick={() => void start(session, "follow_up")}>{`${session.title} · ${session.place}`}</MenuItem>]
                    : [
                        <MenuItem key={session.room} onClick={() => void start(session, "follow_up")}>{t("{title}: after the current run", { title: session.title })}</MenuItem>,
                        <MenuItem key={`${session.room}:now`} onClick={() => void start(session, "steer")}>{t("{title}: now", { title: session.title })}</MenuItem>,
                      ],
                )}
                <MenuSeparator />
                <MenuGroup>
                  <MenuGroupLabel>{t("In a new session")}</MenuGroupLabel>
                  <FolderItems fresh={fresh} onFolder={(folder) => void startNew(folder)} />
                </MenuGroup>
              </MenuPopup>
            </Menu>
          ) : (
            <>
              {isAnswer(item) ? (
                <Menu>
                  <MenuTrigger render={<Button size="xs" disabled={busy} />}>{t("Continue with this")}</MenuTrigger>
                  <MenuPopup align="start" className="min-w-64">
                    <MenuGroup>
                      <MenuGroupLabel>{t("The answer goes to the session as a prompt from {name}", { name: from })}</MenuGroupLabel>
                      {reachable.length === 0 ? <MenuItem disabled>{t("No session of yours is open")}</MenuItem> : null}
                      {reachable.map((session) => (
                        <MenuItem key={session.room} onClick={() => void continueWith(session)}>{sessionLabel(session)}</MenuItem>
                      ))}
                    </MenuGroup>
                    <MenuSeparator />
                    <MenuGroup>
                      <MenuGroupLabel>{t("In a new session")}</MenuGroupLabel>
                      <FolderItems fresh={fresh} onFolder={(folder) => void continueNew(folder)} />
                    </MenuGroup>
                  </MenuPopup>
                </Menu>
              ) : null}
              <Button size="xs" variant={isAnswer(item) ? "outline" : "default"} disabled={busy} onClick={() => void act({ verb: "done" })}>{t("Got it")}</Button>
            </>
          )}
          <Button size="xs" variant="outline" disabled={busy} onClick={() => setWriting("answer")}>{isAnswer(item) ? t("Reply") : t("Answer")}</Button>
          {work && !handoff ? draftMenu : null}
          {item.state === "accepted" ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => setWriting("done")}>{t("Done")}</Button>
          ) : (
            <>
              <Menu>
                <MenuTrigger render={<Button size="xs" variant="ghost" disabled={busy} />}>{t("Later")}</MenuTrigger>
                <MenuPopup align="start">
                  <MenuItem onClick={() => void act({ verb: "snooze", snoozeUntil: new Date(Date.now() + 3 * 3_600_000).toISOString() })}>{t("In 3 hours")}</MenuItem>
                  <MenuItem onClick={() => void act({ verb: "snooze", snoozeUntil: tomorrowMorning().toISOString() })}>{t("Tomorrow morning")}</MenuItem>
                </MenuPopup>
              </Menu>
              {work && !handoff && others.length > 0 ? (
                <Menu>
                  <MenuTrigger render={<Button size="xs" variant="ghost" disabled={busy} />}>{t("Pass on")}</MenuTrigger>
                  <MenuPopup align="start" className="max-h-64">
                    {others.map((member) => (
                      <MenuItem key={member.account_id} onClick={() => void act({ verb: "pass_on", passToAccount: member.account_id })}>{member.name}</MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
              ) : null}
              {work ? <Button size="xs" variant="ghost" disabled={busy} onClick={() => setWriting("decline")}>{t("Decline")}</Button> : null}
              {item.kind === "ask" ? (
                <Menu>
                  <MenuTrigger render={<Button size="xs" variant="ghost" disabled={busy} />}>{rule === undefined ? t("Rule…") : t("Rule: on")}</MenuTrigger>
                  <MenuPopup align="start" className="min-w-72">
                    <MenuGroup>
                      <MenuGroupLabel>{t("For {name}'s next questions", { name: from })}</MenuGroupLabel>
                      <MenuItem onClick={() => setRule(item.from_account, "queue")}>{`${rule?.does === "queue" ? "✓ " : ""}${t("Put them in my session's queue")}`}</MenuItem>
                      <MenuItem onClick={() => setRule(item.from_account, "draft")}>{`${rule?.does === "draft" ? "✓ " : ""}${t("Have my agent read and draft a reply")}`}</MenuItem>
                      {rule !== undefined ? <MenuItem onClick={() => setRule(item.from_account, null)}>{t("No rule")}</MenuItem> : null}
                    </MenuGroup>
                  </MenuPopup>
                </Menu>
              ) : null}
            </>
          )}
        </div>
      )}
    </article>
  );
}
