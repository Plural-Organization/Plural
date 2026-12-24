// A session that works in a git worktree of its own (ADR 0044): which branch it is on, how far that
// is from the branch it was cut from, and the two ways its work ends: merged into that branch, or
// thrown away with the worktree. Discarding always asks first.
import { DaemonError, type TeamTask, type WorktreeStanding } from "@plural/client";
import { BookOpenIcon, ForwardIcon, GitBranchPlusIcon, GitMergeIcon, GitPullRequestIcon, Trash2Icon } from "lucide-react";
import { createContext, use, useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { daemon, reason } from "~/platform";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Notice } from "./ChangesTab";
import { usePulls } from "~/state/useTaskFollow";
import { hub } from "~/state/hub";
import { HandOver } from "../hub/tasks/HandOver";
import { taskProblem } from "../hub/tasks/parts";
import { waitingHandoff } from "~/lib/tasks";
import { PullBar } from "./PullBar";
import { SendForReview } from "./SendForReview";

/** The agent was asked to send the work for review (ADR 0064): the window opens as if its button was pressed. */
export const ReviewAsked = createContext<{ asked: boolean; onOpened: () => void }>({ asked: false, onOpened: () => undefined });

/** Nothing in it that the base does not have, as far as git knows. */
const settled = (standing: WorktreeStanding): boolean => standing.ahead === 0 && !standing.dirty && standing.unknown !== true;

/** What there is to merge, in words. */
export function standingText(standing: WorktreeStanding, inReview = true): string {
  const commits = standing.ahead === 1 ? t("1 commit") : t("{count} commits", { count: standing.ahead });
  if (standing.gone) return standing.ahead > 0 ? t("Its folder is gone. {commits} left on its branch", { commits }) : t("Its folder is gone");
  if (standing.unknown) return t("Could not compare it with {base}", { base: standing.base });
  if (standing.sent === true && standing.ahead > 0) return inReview ? t("All of it is sent for review") : t("All of it is pushed");
  if (standing.ahead > 0 && standing.dirty) return t("{commits} and changes not committed yet", { commits });
  if (standing.ahead > 0) return t("{commits} ahead of {base}", { commits, base: standing.base });
  return standing.dirty ? t("Changes not committed yet") : t("From {base}. Nothing to merge yet", { base: standing.base });
}

/** What the dialog says discarding does: with a warning, unless there is surely nothing to lose. */
export function discardText(standing: WorktreeStanding): string {
  const { branch } = standing;
  if (settled(standing)) return t("The worktree and its branch {branch} are removed and the session stops. Its chat stays.", { branch });
  if (standing.unknown) return t("Could not tell what on {branch} is merged. What is not will be deleted with the worktree, and the session stops. Its chat stays. This can't be undone.", { branch });
  return t("{what} on {branch} will be deleted with the worktree, and the session stops. Its chat stays. This can't be undone.", { what: standingText({ ...standing, gone: false }), branch });
}

/**
 * `seen` changes whenever git was read again, so the bar follows the agent's work. A session that
 * has no worktree shows nothing, and is asked about once. Give it `key={room}`: a merge that ends
 * after another session was opened says nothing there.
 */
export function WorktreeBar({ room, seen, running, said, onStory, onAsk, onRefresh, onReviewed, onDiscarded }: { room: string; seen: unknown; running: boolean; /** The agent's last answer. */ said: string; /** Shows the whole work by chapter. */ onStory: () => void; onAsk: (text: string) => void; onRefresh: () => Promise<void>; /** The branch whose work goes for review, not by a plain push. */ onReviewed: (branch: string) => void; onDiscarded: () => void }) {
  // Undefined until the engine has said; null for a session in a plain folder.
  const [standing, setStanding] = useState<WorktreeStanding | null | undefined>(undefined);
  const [busy, setBusy] = useState<"merge" | "discard" | null>(null);
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const [handing, setHanding] = useState(false);
  const [task, setTask] = useState<TeamTask | null>(null);
  // A colleague has the task now: this copy only shows what it was.
  const [lost, setLost] = useState(false);
  const [heir, setHeir] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [merged, setMerged] = useState<string | null>(null);
  const plain = standing === null;
  const read = (found: WorktreeStanding) => {
    setStanding(found);
    if (found.task !== undefined) onReviewed(found.branch);
    // What was merged is said until there is something to merge again.
    if (!settled(found)) setMerged(null);
  };

  // A repair is committed and pushed without a click here (ADR 0058), so nothing else says that what is shown is old.
  const pull = usePulls()[room];
  const head = pull?.head;
  const headSeen = useRef(head);
  useEffect(() => {
    if (headSeen.current !== head) void onRefresh();
    headSeen.current = head;
  }, [head]);

  useEffect(() => {
    if (plain) return;
    let stale = false;
    daemon()
      .worktree(room)
      .then(
        (found) => !stale && read(found),
        // An older engine has no such address either: both mean there is nothing to show.
        (error) => !stale && error instanceof DaemonError && (error.status === 404 || error.status === 405) && setStanding(null),
      );
    return () => {
      stale = true;
    };
  }, [room, seen, plain, head]);

  // Whether it is being handed over, by whichever way that was asked for: the agent does it too.
  const taskId = standing?.task;
  useEffect(() => {
    if (taskId === undefined) return;
    let current = true;
    void hub().task(taskId).then(async (found) => {
      const working = found.state === "taken" || found.state === "review";
      const passed = working && waitingHandoff(found) === null && (found.handoff != null || found.last_from != null);
      // The engine knows whose sign-in this computer has, and refuses to send what is not theirs.
      const refused = passed && (await daemon().outgoingTask(room).then(() => false, (error: unknown) => error instanceof DaemonError && error.code === "not_yours"));
      if (!current) return;
      setTask(found);
      setLost(refused);
    }, () => undefined);
    return () => {
      current = false;
    };
  }, [room, taskId, seen, running]);
  const handoff = task === null ? null : waitingHandoff(task);
  const to = handoff?.to ?? (lost ? task?.taken_by : null) ?? null;
  const organization = task?.organization_id;
  useEffect(() => {
    if (to === null || organization === undefined) return;
    let current = true;
    hub().members(organization).then((found) => current && setHeir(found.find((member) => member.account_id === to)?.name ?? null), () => undefined);
    return () => {
      current = false;
    };
  }, [to, organization]);

  // Sending goes on being offered until there is a pull request: a push may have gone through and the rest not.
  const allSent = pull !== undefined && standing?.sent === true;
  const sendable = standing != null && standing.task !== undefined && !standing.gone && !settled(standing) && !allSent && !lost && !running;
  const { asked, onOpened } = use(ReviewAsked);
  useEffect(() => {
    // With nothing to send the bar itself says why.
    if (!asked || standing === undefined || running || busy !== null) return;
    if (sendable) setSending(true);
    onOpened();
  }, [asked, standing, running, busy, sendable]);
  if (standing === undefined || standing === null) return null;

  const merge = async () => {
    setBusy("merge");
    setProblem(null);
    try {
      const done = await daemon().mergeWorktree(room);
      setMerged(done.merged === 1 ? t("Merged 1 commit into {base}", { base: done.base }) : t("Merged {count} commits into {base}", { count: done.merged, base: done.base }));
      // Read here too: the changes panel may be unable to read git and so would not ask again.
      const [found] = await Promise.all([daemon().worktree(room), onRefresh()]);
      read(found);
    } catch (error) {
      setProblem(t(reason(error)));
    } finally {
      setBusy(null);
    }
  };
  const keep = async () => {
    if (task === null) return;
    setProblem(null);
    try {
      setTask(await hub().actOnTask(task.id, { verb: "keep" }, crypto.randomUUID()));
    } catch (error) {
      setProblem(taskProblem(error));
    }
  };
  const discard = async () => {
    setBusy("discard");
    setProblem(null);
    try {
      await daemon().discardWorktree(room);
      setAsking(false);
      onDiscarded();
    } catch (error) {
      setProblem(t(reason(error)));
      setAsking(false);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label={t("Worktree")} className="mb-1.5 rounded-xl bg-foreground/[0.03] p-2.5 ring-1 ring-foreground/6 ring-inset">
      <div className="flex min-w-0 items-center gap-2">
        <GitBranchPlusIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <p className="min-w-0 flex-1 truncate font-mono text-xs" title={standing.branch}>
          {standing.branch}
        </p>
        <Button size="icon-xs" variant="ghost-muted" disabled={busy !== null} aria-label={t("Discard the worktree")} title={t("Discard the worktree")} onClick={() => setAsking(true)}>
          <Trash2Icon />
        </Button>
      </div>
      {/* Beside each other while the words keep a readable width; else the button takes a line of its own. */}
      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-[999_1_10rem] text-2xs text-pretty text-muted-foreground" aria-live="polite">
          {merged ?? standingText(standing, task === null || task.state !== "taken")}
        </p>
        {/* A team's task goes to the others for review, not into this folder (ADR 0058). */}
        {standing.task === undefined ? <Button size="xs" className="flex-[1_0_auto]" disabled={standing.gone || settled(standing) || busy !== null || running} title={running ? t("Wait for the agent to finish") : undefined} onClick={() => void merge()}>
          {busy === "merge" ? <Spinner size="sm" /> : <GitMergeIcon />} {t("Merge into {base}", { base: standing.base })}
        </Button> : lost ? null : (
          <Button size="xs" className="flex-[1_0_auto]" disabled={!sendable || busy !== null} title={running ? t("Wait for the agent to finish") : undefined} onClick={() => setSending(true)}>
            <GitPullRequestIcon /> {t("Send for review")}
          </Button>
        )}
        {standing.task === undefined || handoff !== null || lost ? null : (
          <Button size="xs" variant="outline" className="flex-[1_0_auto]" disabled={standing.gone || busy !== null || running} title={running ? t("Wait for the agent to finish") : undefined} onClick={() => setHanding(true)}>
            <ForwardIcon /> {t("Hand over")}
          </Button>
        )}
      </div>
      {lost ? <p role="status" className="mt-2 rounded-lg bg-muted px-2 py-1.5 text-2xs">{heir === null ? t("A colleague has this task now. Nothing is sent from here.") : t("{name} has this task now. Nothing is sent from here.", { name: heir })}</p> : null}
      {handoff === null ? null : (
        <div role="status" className="mt-2 flex items-center gap-2 rounded-lg bg-warning-surface px-2 py-1.5 text-2xs">
          <span className="min-w-0 flex-1">{to === null || heir === null ? t("Waits for whoever takes it first") : t("Waits for {name} to take it", { name: heir })}</span>
          <Button size="xs" variant="outline" onClick={() => void keep()}>{t("Keep it")}</Button>
        </div>
      )}
      {/* The files below are only what is not committed: this is the way to all of the work once it is. */}
      {standing.gone || settled(standing) ? null : (
        <Button size="xs" variant="ghost-muted" className="mt-1 -ms-1.5" onClick={onStory}>
          <BookOpenIcon /> {t("Read by chapter")}
        </Button>
      )}
      {standing.task === undefined ? null : <PullBar room={room} running={running} onAsk={onAsk} />}
      {handing ? <HandOver task={null} room={room} onDone={(done) => { setTask(done); void onRefresh(); daemon().worktree(room).then(read, () => undefined); }} onClose={() => setHanding(false)} /> : null}
      {sending ? <SendForReview room={room} said={said} onAsk={onAsk} onSent={() => {
        void onRefresh();
        // Git shows nothing new after a push of what was committed, so the bar asks for itself.
        daemon().worktree(room).then(read, () => undefined);
      }} onClose={() => setSending(false)} /> : null}
      {problem !== null ? (
        <div className="mt-2 -mb-3">
          <Notice text={problem} onDismiss={() => setProblem(null)} />
        </div>
      ) : null}
      <Dialog open={asking} onOpenChange={(open) => !open && busy === null && setAsking(false)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Discard this session's work?")}</DialogTitle>
            <DialogDescription>{discardText(standing)}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={busy !== null} onClick={() => setAsking(false)}>
              {t("Cancel")}
            </Button>
            <Button variant="destructive" disabled={busy !== null} onClick={() => void discard()}>
              {busy === "discard" ? <Spinner size="sm" /> : null} {t("Discard the work")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </section>
  );
}
