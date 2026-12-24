// A task goes to a colleague with the work so far (ADR 0063): to whom, the note they and their agent get, and the
// files that are committed for it. Nothing leaves this computer before the person sends it.
import { DaemonError, type OrgMember, type OutgoingTask, type TeamTask } from "@plural/client";
import { ForwardIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { lang, LANGUAGES, t } from "~/i18n";
import { MAX_TEXT, waitingHandoff } from "~/lib/tasks";
import { daemon } from "~/platform";
import { hub } from "~/state/hub";
import { askIn } from "~/state/inboxRun";
import { linkOf } from "~/state/mission";
import { Button } from "../../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { ago } from "../ChannelBlock";
import { PersonAvatar } from "../people";
import { once, Pick, Room, taskProblem, Words } from "./parts";

/** The choice of nobody in particular. Not empty: an empty one is not chosen yet. */
const ANYONE = "*";

/** What the session's agent is asked: the colleague has the code and the task, and never this conversation. */
export const notePrompt = (language: string): string =>
  `A colleague will go on with this task from this branch, with an agent of their own. They see the code and the task's text, not this conversation. Write the note they get, in ${language}, under 1200 characters: what is done, what is left, where it is stuck and what was tried, and how to check it. Name files where it helps. Only facts about the work: no secrets, nothing personal. Answer with the note alone, without a heading or a greeting.`;

export interface HandOverWords {
  toAccount: string | null;
  note: string;
}

export function HandOverForm({ outgoing, colleagues, drafted, writing, busy, failure, onSend, onClose }: { /** What this computer would push; null where the work is not here. */ outgoing: OutgoingTask | null; colleagues: readonly OrgMember[]; /** The agent's note, once it has written one. */ drafted: string | null; writing: boolean; busy: boolean; failure: string | null; onSend: (words: HandOverWords) => void; onClose: () => void }) {
  const [to, setTo] = useState("");
  // Null until the person writes: then the agent's words never replace theirs.
  const [typed, setTyped] = useState<string | null>(null);
  const note = typed ?? drafted ?? "";
  const field = "flex flex-col gap-1.5 text-xs font-medium";
  const too = [...note.trim()].length > MAX_TEXT;
  return (
    <>
      <DialogPanel className="flex flex-col gap-4">
        <div className={field}>
          {t("Who goes on with it")}
          <Pick label={t("Who goes on with it")} placeholder={t("Choose a colleague")} value={to} onPick={setTo} options={[...colleagues.map((member) => ({ id: member.account_id, label: member.name })), { id: ANYONE, label: t("Whoever takes it first") }]} />
        </div>
        <label className={field}>
          <span className="flex items-center gap-2">
            {t("What is done and what is left")}
            {writing && typed === null ? <span role="status" className="flex items-center gap-1.5 font-normal text-muted-foreground"><Spinner size="xs" /> {t("Your agent is writing it…")}</span> : null}
          </span>
          <Textarea value={note} rows={7} disabled={busy} aria-describedby="handover-room" onChange={(event) => setTyped(event.target.value)} />
          <Room id="handover-room" text={note} limit={MAX_TEXT} />
        </label>
        {outgoing !== null && outgoing.uncommitted.length > 0 ? (
          <section>
            <h3 className="text-xs font-medium">{t("Not committed yet, will be committed and go with it")}</h3>
            <ul className="mt-1.5 max-h-32 overflow-y-auto rounded-lg border">
              {outgoing.uncommitted.map((path) => <li key={path} className="truncate px-2.5 py-1.5 font-mono text-xs" title={path}>{path}</li>)}
            </ul>
          </section>
        ) : null}
        <p className="text-xs text-pretty text-muted-foreground">{outgoing === null ? t("Only what was already pushed goes with it. The whole organization can read the note.") : t("The branch is pushed with your own sign-in. The whole organization can read the note, and nobody gets your conversation with the agent.")}</p>
        {failure !== null ? <p role="alert" className="rounded-lg bg-error-surface px-2.5 py-2 text-xs text-pretty text-destructive-foreground">{failure}</p> : null}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
        <Button disabled={busy || to === "" || too} onClick={() => onSend({ toAccount: to === ANYONE ? null : to, note: note.trim() })}>
          {busy ? <Spinner size="sm" /> : <ForwardIcon />} {t("Hand over")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** `room` is the session on this computer that works on it; without one only the note is sent. */
export function HandOver({ task: given, room, onDone, onClose }: { task: TeamTask | null; room: string | null; onDone: (task: TeamTask) => void; onClose: () => void }) {
  const [outgoing, setOutgoing] = useState<OutgoingTask | null>(null);
  const [colleagues, setColleagues] = useState<OrgMember[]>([]);
  const [drafted, setDrafted] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    if (room !== null) {
      daemon().outgoingTask(room).then((found) => alive.current && setOutgoing(found), (error: unknown) => alive.current && setFailure(taskProblem(error)));
      const link = linkOf(room);
      if (link !== null) {
        setWriting(true);
        // Without the agent's note the person writes their own.
        askIn(link, "handover", notePrompt(LANGUAGES.find((item) => item.value === lang())?.label ?? "English"))
          .then((text) => alive.current && setDrafted(text.trim()), () => undefined)
          .finally(() => alive.current && setWriting(false));
      }
    }
    return () => {
      alive.current = false;
    };
  }, [room]);

  const task = outgoing?.task ?? given;
  const organization = task?.organization_id;
  const me = task?.taken_by;
  useEffect(() => {
    if (organization === undefined) return;
    hub().members(organization).then((found) => alive.current && setColleagues(found.filter((member) => member.account_id !== me)), (error: unknown) => alive.current && setFailure(taskProblem(error)));
  }, [organization, me]);

  const send = async ({ toAccount, note }: HandOverWords) => {
    if (task === null) return;
    setBusy(true);
    setFailure(null);
    try {
      onDone(room === null || outgoing === null ? await hub().actOnTask(task.id, { verb: "hand_over", toAccount, note }, once()) : await daemon().handOverTask(room, { toAccount, note, files: outgoing.files }));
      onClose();
    } catch (error) {
      if (!alive.current) return;
      setFailure(taskProblem(error));
      // The list on screen is an old one: the new one is shown before anything is sent.
      if (room !== null && error instanceof DaemonError && error.code === "files_changed") void daemon().outgoingTask(room).then((found) => alive.current && setOutgoing(found), () => undefined);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Hand over to a colleague")}</DialogTitle>
          <DialogDescription>{t("It stays yours until they take it.")}</DialogDescription>
        </DialogHeader>
        {task === null || (room !== null && outgoing === null) ? (
          <DialogPanel>{failure === null ? <div role="status" className="flex justify-center py-6"><Spinner /></div> : <p role="alert" className="text-sm text-destructive-foreground">{failure}</p>}</DialogPanel>
        ) : (
          <HandOverForm outgoing={outgoing} colleagues={colleagues} drafted={drafted} writing={writing} busy={busy} failure={failure} onSend={(words) => void send(words)} onClose={onClose} />
        )}
      </DialogPopup>
    </Dialog>
  );
}

/** The note that came with the work. It is a colleague's, so what cannot be seen in it is marked, as in the task's text. */
export function HandoffNote({ task, nameOf, profile }: { task: TeamTask; nameOf: (account: string) => string; profile?: Parameters<typeof PersonAvatar>[0]["profile"] }) {
  const handoff = task.handoff;
  if (handoff == null) return null;
  const waits = waitingHandoff(task) !== null;
  const files = handoff.files ?? 0;
  return (
    <section aria-label={t("Note with the work")} className="mt-5 rounded-lg border bg-muted/30 px-3 py-2.5">
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <PersonAvatar profile={profile} account={handoff.by} name={nameOf(handoff.by)} size={18} />
        <span className="min-w-0 flex-1">
          {[waits ? t("{name} hands it over", { name: nameOf(handoff.by) }) : t("{name} handed it over", { name: nameOf(handoff.by) }), files > 0 ? t("{count} {count:file|files} changed", { count: files }) : null].filter(Boolean).join(", ")}
        </span>
        <time dateTime={handoff.at}>{ago(handoff.at)}</time>
      </p>
      {handoff.note ? <div className="mt-2 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap"><Words text={handoff.note} /></div> : null}
    </section>
  );
}
