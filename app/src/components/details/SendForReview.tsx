// The work on a team's task goes to the others (ADR 0058): what will be pushed is shown first, with the words of the
// pull request, and nothing leaves this computer before the person sends it.
import { DaemonError, type OrgMember, type OutgoingTask, type SentTask } from "@plural/client";
import { ExternalLinkIcon, FileIcon, GitCommitHorizontalIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "~/i18n";
import { storyText, type Story } from "~/lib/chapters";
import { daemon, reason } from "~/platform";
import { hub } from "~/state/hub";
import { shareStory, storyNow } from "~/state/story";
import { Pick } from "../hub/tasks/parts";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";

const MAX_TEXT = 20_000;

/** What the agent said without what it asks the person at the end, such as whether to commit: reviewers cannot answer that. */
function withoutQuestions(said: string): string {
  const parts = said.trim().split(/\n\s*\n/);
  while (parts.length > 1 && /[?？]\s*$/.test(parts[parts.length - 1]!)) parts.pop();
  return parts.join("\n\n");
}

/** The pull request's text to begin with: the change in chapters if it was told, else what each commit says it does, or with none the agent's last answer. */
export const reviewText = (commits: readonly string[], said: string, story: Story | null): string => (story !== null ? storyText(story) : commits.length > 0 ? commits.map((subject) => `- ${subject}`).join("\n") : withoutQuestions(said)).slice(0, MAX_TEXT);

/** What the agent is asked after a conflict: the base was fetched already, so this needs no network. */
export const conflictPrompt = (upstream: string): string => `Merge ${upstream} into this branch and resolve the conflicts, keeping what both sides meant. Run the tests that cover the files involved, commit the merge, and tell me what you chose in each conflict. Do not push.`;

/** Whom to offer as the one to look: who is asked now, or who looked at what was sent before. */
export const likelyReviewer = ({ reviewer, last_verb, last_by }: OutgoingTask["task"]): string => reviewer ?? (last_verb === "reviewed" ? last_by : null) ?? "";

export interface Failure {
  text: string;
  conflicts: boolean;
}

export function ReviewForm({ outgoing, said, story, colleagues, busy, failure, onSend, onAsk, onClose }: { outgoing: OutgoingTask; said: string; story: Story | null; /** Who may be asked to look at it. */ colleagues: readonly OrgMember[]; busy: boolean; failure: Failure | null; onSend: (title: string, text: string, reviewer: string | null) => void; onAsk: () => void; onClose: () => void }) {
  const [title, setTitle] = useState(outgoing.task.title);
  const [text, setText] = useState(() => reviewText(outgoing.commits, said, story));
  const [reviewer, setReviewer] = useState(() => likelyReviewer(outgoing.task));
  // Somebody who has left since is not asked again.
  const asked = colleagues.some((member) => member.account_id === reviewer) ? reviewer : "";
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
        {!nothing && colleagues.length > 0 ? (
          <div className={field}>
            {t("Who should look at it")}
            <Pick label={t("Who should look at it")} value={asked} onPick={setReviewer} options={[{ id: "", label: t("Nobody in particular") }, ...colleagues.map((member) => ({ id: member.account_id, label: member.name }))]} />
          </div>
        ) : null}
        {!nothing && !again && !outgoing.opens ? <p className="text-xs text-pretty text-muted-foreground">{t("The branch is pushed, and you open the pull request on its page. Sign in with “gh auth login” to have it opened for you.")}</p> : null}
        {failure !== null ? <p role="alert" className="rounded-lg bg-error-surface px-2.5 py-2 text-xs text-pretty text-destructive-foreground">{failure.text}</p> : null}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
        {failure?.conflicts ? (
          <Button onClick={onAsk}>{t("Let the agent resolve it")}</Button>
        ) : (
          <Button disabled={busy || nothing || title.trim() === ""} onClick={() => onSend(title.trim(), text.trim(), asked === "" ? null : asked)}>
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
  // Undefined until it is known to be of the code as it is now.
  const [story, setStory] = useState<Story | null>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sent, setSent] = useState<SentTask | null>(null);
  const [colleagues, setColleagues] = useState<OrgMember[]>([]);
  const [unasked, setUnasked] = useState<string | null>(null);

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

  const first = outgoing === null ? null : outgoing.task.pull_request == null;
  useEffect(() => {
    if (first === null) return;
    // Only a new pull request takes its words from the story.
    if (!first) return setStory(null);
    let current = true;
    storyNow(room).then((found) => current && setStory(found), () => current && setStory(null));
    return () => {
      current = false;
    };
  }, [room, first]);

  const organization = outgoing?.task.organization_id;
  const me = outgoing?.task.taken_by;
  useEffect(() => {
    if (organization === undefined) return;
    let current = true;
    // Without the list the work can still be sent, and somebody asked from the task's own menu.
    hub().members(organization).then((found) => current && setColleagues(found.filter((member) => member.account_id !== me)), () => undefined);
    return () => {
      current = false;
    };
  }, [organization, me]);

  const send = async (title: string, text: string, reviewer: string | null) => {
    if (outgoing === null) return;
    setBusy(true);
    setFailure(null);
    try {
      const done = await daemon().sendTask(room, { title, text, files: outgoing.files });
      await shareStory(room, done.task.id);
      // The work is sent whatever comes of asking somebody.
      if (colleagues.length > 0 && done.task.state === "review" && reviewer !== (done.task.reviewer ?? null)) {
        await hub().actOnTask(done.task.id, { verb: "ask_review", toAccount: reviewer }, crypto.randomUUID()).catch((error: unknown) => setUnasked(t("Nobody was asked to look at it: {reason}", { reason: t(reason(error)) })));
      }
      setSent(done);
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
        {sent !== null && unasked !== null ? (
          <DialogPanel><p role="alert" className="text-sm text-destructive-foreground">{unasked}</p></DialogPanel>
        ) : null}
        {sent !== null ? (
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>{t("Close")}</Button>
            {link !== null ? (
              <Button render={<a href={link} target="_blank" rel="noopener noreferrer" />}>
                <ExternalLinkIcon /> {t("Open the pull request")}
              </Button>
            ) : null}
          </DialogFooter>
        ) : outgoing === null || story === undefined ? (
          <DialogPanel>{failure === null ? <div className="flex flex-col items-center gap-2 py-6 text-sm text-muted-foreground" role="status"><Spinner />{outgoing === null ? null : t("Bringing the chapters up to date…")}</div> : <p role="alert" className="text-sm text-destructive-foreground">{failure.text}</p>}</DialogPanel>
        ) : (
          <ReviewForm outgoing={outgoing} said={said} story={story} colleagues={colleagues} busy={busy} failure={failure} onSend={(title, text, reviewer) => void send(title, text, reviewer)} onAsk={() => { onAsk(conflictPrompt(outgoing.upstream)); onClose(); }} onClose={onClose} />
        )}
      </DialogPopup>
    </Dialog>
  );
}
