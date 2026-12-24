// The work on a team's task goes to the others (ADR 0058): what will be pushed is shown first, with the words of the
// pull request, and nothing leaves this computer before the person sends it.
import { DaemonError, type OutgoingTask, type SentTask } from "@plural/client";
import { ExternalLinkIcon, FileIcon, GitCommitHorizontalIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "~/i18n";
import { daemon, reason } from "~/platform";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";

const MAX_TEXT = 20_000;

/** The pull request's text to begin with: what each commit says it does, or with none the agent's last answer. */
export const reviewText = (commits: readonly string[], said: string): string => (commits.length > 0 ? commits.map((subject) => `- ${subject}`).join("\n") : said.trim()).slice(0, MAX_TEXT);

/** What the agent is asked after a conflict: the base was fetched already, so this needs no network. */
export const conflictPrompt = (upstream: string): string => `Merge ${upstream} into this branch and resolve the conflicts, keeping what both sides meant. Run the tests that cover the files involved, commit the merge, and tell me what you chose in each conflict. Do not push.`;

export interface Failure {
  text: string;
  conflicts: boolean;
}

export function ReviewForm({ outgoing, said, busy, failure, onSend, onAsk, onClose }: { outgoing: OutgoingTask; said: string; busy: boolean; failure: Failure | null; onSend: (title: string, text: string) => void; onAsk: () => void; onClose: () => void }) {
  const [title, setTitle] = useState(outgoing.task.title);
  const [text, setText] = useState(() => reviewText(outgoing.commits, said));
  const field = "flex flex-col gap-1.5 text-xs font-medium";
  const again = outgoing.task.pull_request != null;
  const nothing = outgoing.commits.length === 0 && outgoing.uncommitted.length === 0;
  return (
    <>
      <DialogPanel className="flex flex-col gap-4">
        {again ? null : (
          <>
            <label className={field}>
              {t("Title")}
              <Input value={title} maxLength={200} disabled={busy} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className={field}>
              {t("What changed")}
              <Textarea value={text} rows={5} maxLength={MAX_TEXT} disabled={busy} onChange={(event) => setText(event.target.value)} />
            </label>
          </>
        )}
        {again && outgoing.commits.length > 0 ? <Listed title={t("Commits")} icon={<GitCommitHorizontalIcon />} items={outgoing.commits} /> : null}
        {outgoing.uncommitted.length > 0 ? <Listed title={t("Not committed yet, will be committed and sent")} icon={<FileIcon />} items={outgoing.uncommitted} mono /> : null}
        {nothing ? <p className="text-sm text-muted-foreground">{again ? t("All of it is sent for review") : t("The session changed nothing yet.")}</p> : null}
        {!nothing && !again && !outgoing.opens ? <p className="text-xs text-pretty text-muted-foreground">{t("The branch is pushed, and you open the pull request on its page. Sign in with “gh auth login” to have it opened for you.")}</p> : null}
        {failure !== null ? <p role="alert" className="rounded-lg bg-error-surface px-2.5 py-2 text-xs text-pretty text-destructive-foreground">{failure.text}</p> : null}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
        {failure?.conflicts ? (
          <Button onClick={onAsk}>{t("Let the agent resolve it")}</Button>
        ) : (
          <Button disabled={busy || nothing || title.trim() === ""} onClick={() => onSend(title.trim(), text.trim())}>
            {busy ? <Spinner size="sm" /> : null} {again ? t("Send the changes") : t("Send for review")}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function Listed({ title, icon, items, mono = false }: { title: string; icon: React.ReactNode; items: readonly string[]; mono?: boolean }) {
  return (
    <section>
      <h3 className="text-xs font-medium">{title}</h3>
      <ul className="mt-1.5 max-h-40 overflow-y-auto rounded-lg border">
        {items.map((item, index) => (
          <li key={index} className="flex items-center gap-2 px-2.5 py-1.5 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
            {icon}
            <span className={mono ? "min-w-0 truncate font-mono" : "min-w-0 truncate"} title={item}>{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SendForReview({ room, said, onAsk, onSent, onClose }: { room: string; /** The agent's last answer. */ said: string; /** Sends a prompt to the session's agent. */ onAsk: (text: string) => void; onSent: () => void; onClose: () => void }) {
  const [outgoing, setOutgoing] = useState<OutgoingTask | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sent, setSent] = useState<SentTask | null>(null);

  useEffect(() => {
    let current = true;
    daemon()
      .outgoingTask(room)
      .then(
        (found) => current && setOutgoing(found),
        (error: unknown) => current && setFailure({ text: t(reason(error)), conflicts: false }),
      );
    return () => {
      current = false;
    };
  }, [room]);

  const send = async (title: string, text: string) => {
    if (outgoing === null) return;
    setBusy(true);
    setFailure(null);
    try {
      setSent(await daemon().sendTask(room, { title, text, files: outgoing.files }));
      onSent();
    } catch (error) {
      const code = error instanceof DaemonError ? error.code : null;
      const conflicts = code === "conflicts";
      setFailure({ text: conflicts ? t("The newest {base} conflicts with this work, so nothing was sent.", { base: outgoing.base }) : t(reason(error)), conflicts });
      // The list on screen is an old one: the new one is shown before anything is sent.
      if (code === "files_changed") void daemon().outgoingTask(room).then(setOutgoing, () => undefined);
    } finally {
      setBusy(false);
    }
  };
  const link = sent === null ? null : (sent.pull_request ?? sent.page);

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{sent === null ? t("Send for review") : t("Sent for review")}</DialogTitle>
          <DialogDescription>
            {sent !== null
              ? sent.pull_request === null && sent.page !== null
                ? t("The branch is pushed. Open the pull request on its page.")
                : t("Your colleagues see the task in review.")
              : outgoing === null
                ? null
                : t("The newest {base} is merged into {branch}, and the branch is pushed with your own sign-in.", { base: outgoing.base, branch: outgoing.branch })}
          </DialogDescription>
        </DialogHeader>
        {sent !== null ? (
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>{t("Close")}</Button>
            {link !== null ? (
              <Button render={<a href={link} target="_blank" rel="noopener noreferrer" />}>
                <ExternalLinkIcon /> {t("Open the pull request")}
              </Button>
            ) : null}
          </DialogFooter>
        ) : outgoing === null ? (
          <DialogPanel>{failure === null ? <div className="flex justify-center py-6 text-muted-foreground"><Spinner /></div> : <p role="alert" className="text-sm text-destructive-foreground">{failure.text}</p>}</DialogPanel>
        ) : (
          <ReviewForm outgoing={outgoing} said={said} busy={busy} failure={failure} onSend={(title, text) => void send(title, text)} onAsk={() => { onAsk(conflictPrompt(outgoing.upstream)); onClose(); }} onClose={onClose} />
        )}
      </DialogPopup>
    </Dialog>
  );
}
