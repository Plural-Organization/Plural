// What the agent (or anyone) changed in a hosted session's folder, read from git. The folder may hold
// several repositories: the tab works in one at a time, and shows its branch, the changed files grouped
// by kind with their line counts, and a commit box; or its commits; or its stashes. Any of them opens in the
// wide pane beside it. Discarding always asks first; nothing here forces a push, resets hard or cleans.
import { ArchiveIcon, ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronLeftIcon, CloudDownloadIcon, EllipsisIcon, FolderGit2Icon, HistoryIcon, LayersIcon, MinusIcon, RefreshCwIcon, ScanSearchIcon, Undo2Icon, WandSparklesIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { agoPhrase, shell, type ChangedFile, type ChangeGroup, type GitStatus, type Repository } from "~/platform";
import type { Changes } from "~/session/useChanges";
import { DiffStats } from "../chat/DiffView";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { CommitList, StashList } from "./RepositoryHistory";
import { BranchMenu, RepositoryMenu } from "./RepositoryMenus";
import { WorktreeBar } from "./WorktreeBar";

const GROUPS: { id: ChangeGroup; label: string }[] = [
  { id: "conflict", label: "Conflicts" },
  { id: "modified", label: "Modified" },
  { id: "added", label: "Added" },
  { id: "deleted", label: "Deleted" },
  { id: "untracked", label: "Untracked" },
];

const OPERATIONS = { merge: "A merge is under way.", rebase: "A rebase is under way.", "cherry-pick": "A cherry-pick is under way.", revert: "A revert is under way." };

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function names(files: ChangedFile[]): string {
  const list = files.map((file) => baseName(file.path));
  if (list.length === 1) return list[0]!;
  return `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

function commonDir(files: ChangedFile[]): string | null {
  const dirs = files.map((file) => (file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ""));
  let common = dirs[0] ?? "";
  for (const dir of dirs) while (common && dir !== common && !dir.startsWith(`${common}/`)) common = common.includes("/") ? common.slice(0, common.lastIndexOf("/")) : "";
  return common || null;
}

/**
 * A commit message written from the changes themselves: a subject that names what was added,
 * updated or removed, and a body listing each file with its line counts. It is made here, from
 * git, so asking for one never puts a prompt in the session's chat.
 */
export function suggestMessage(files: ChangedFile[]): string {
  if (files.length === 0) return "";
  const verb = (group: ChangeGroup) => (group === "deleted" ? "Remove" : group === "modified" || group === "conflict" ? "Update" : "Add");
  const byVerb = new Map<string, ChangedFile[]>();
  for (const file of files) byVerb.set(verb(file.group), [...(byVerb.get(verb(file.group)) ?? []), file]);
  const order = ["Update", "Add", "Remove"].filter((item) => byVerb.has(item));
  let subject: string;
  if (files.length <= 3) {
    subject = order.map((item, index) => `${index === 0 ? item : item.toLowerCase()} ${names(byVerb.get(item)!)}`).join(", ");
  } else if (order.length === 1) {
    const dir = commonDir(files);
    subject = `${order[0]} ${files.length} files${dir ? ` in ${dir}` : ""}`;
  } else {
    subject = order.map((item, index) => `${index === 0 ? item : item.toLowerCase()} ${byVerb.get(item)!.length}${index === 0 ? (byVerb.get(item)!.length === 1 ? " file" : " files") : ""}`).join(", ");
  }
  if (files.length === 1) return subject;
  const body = files.slice(0, 12).map((file) => `- ${file.path}${file.binary ? " (binary)" : ` (+${file.added} -${file.removed})`}`);
  if (files.length > 12) body.push(`- and ${files.length - 12} more`);
  return `${subject}\n\n${body.join("\n")}`;
}

// Each repository's unsent message, kept while the window is open.
const drafts = new Map<string, string>();

/** What the agent is asked when a person presses Review: its review sub-agent reads the change and reports, and nothing is fixed until the person says so. */
export const REVIEW_PROMPT = "Review the changes in this folder before they are merged: give the task to the review sub-agent, then report its findings as they are. Do not fix anything yet.";

export function ChangesTab({ changes, running, said, onOpen, onStory, onAsk, onSessionEnded }: { changes: Changes; running: boolean; /** The agent's last answer. */ said: string; onOpen: (file: string | null, commit: string | null) => void; /** Shows the whole work by chapter. */ onStory: () => void; /** Sends a prompt to the session's agent. */ onAsk: (text: string) => void; onSessionEnded: () => void }) {
  const { repositories, active, status, error } = changes;
  const [reviewed, setReviewed] = useState<{ room: string; branch: string } | null>(null);
  if (repositories !== null && active === null) return <NoRepository onCheck={changes.refresh} />;
  return (
    <div className="flex flex-1 flex-col">
      <WorktreeBar key={changes.room} room={changes.room} seen={status} running={running} said={said} onStory={onStory} onAsk={onAsk} onRefresh={changes.refresh} onReviewed={(branch) => setReviewed((now) => (now?.room === changes.room && now.branch === branch ? now : { room: changes.room, branch }))} onDiscarded={onSessionEnded} />
      {repositories !== null && active !== null && repositories.length > 1 ? (
        <div className="mb-1.5 rounded-xl bg-foreground/[0.03] p-1 ring-1 ring-foreground/6 ring-inset">
          <RepositoryMenu repositories={repositories} active={active} onPick={changes.pick} onOpen={() => void changes.refresh()} />
        </div>
      ) : null}
      {active === null || status === null ? (
        error ? <Notice text={error} /> : <div className="flex justify-center py-8 text-muted-foreground"><Spinner /></div>
      ) : !status.repo ? (
        <NoRepository onCheck={changes.refresh} />
      ) : (
        <RepositoryChanges key={active.path} changes={changes} active={active} status={status} sent={reviewed?.room === changes.room && reviewed.branch === status.branch} running={running} onOpen={onOpen} onReview={() => onAsk(t(REVIEW_PROMPT))} />
      )}
    </div>
  );
}

function NoRepository({ onCheck }: { onCheck: () => Promise<void> }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl px-4 py-10 text-center">
      <span className="mb-1 flex size-10 items-center justify-center rounded-xl bg-foreground/[0.04] text-muted-foreground ring-1 ring-foreground/8 ring-inset">
        <FolderGit2Icon className="size-5" />
      </span>
      <p className="text-sm font-medium text-balance">{t("This folder is not a git repository")}</p>
      <p className="max-w-64 text-xs text-pretty text-muted-foreground">{t("Changes show up here once the folder is tracked with git. Run git init in the folder to start.")}</p>
      <Button size="xs" variant="ghost-muted" className="mt-1" onClick={() => void onCheck()}>
        <RefreshCwIcon /> {t("Check again")}
      </Button>
    </div>
  );
}

function RepositoryChanges({ changes, active, status, sent, running, onOpen, onReview }: { changes: Changes; active: Repository; status: GitStatus & { repo: true }; /** This branch is pushed by "Send for review" above. */ sent: boolean; running: boolean; onOpen: (file: string | null, commit: string | null) => void; onReview: () => void }) {
  const { room, error, failure, loading, busy, act, view, setView } = changes;
  const repo = active.path;
  const draft = `${room}/${repo}`;
  const [message, setMessage] = useState(() => drafts.get(draft) ?? "");
  useEffect(() => void drafts.set(draft, message), [draft, message]);
  const [done, setDone] = useState<string | null>(null);
  // Committing everything, or changing the files on disk, while the agent still edits would catch its half-done
  // work: ask first.
  const [warn, setWarn] = useState<{ kind: "commit" | "files"; go: () => void } | null>(null);
  useEffect(() => {
    if (done === null) return;
    const timer = window.setTimeout(() => setDone(null), 4000);
    return () => window.clearTimeout(timer);
  }, [done]);

  const { files, operation, last } = status;
  // The message git prepared for the commit that ends a merge, unless something is written already.
  const prepared = operation?.kind === "rebase" ? "" : (operation?.message ?? "");
  useEffect(() => {
    if (prepared !== "") setMessage((current) => (current.trim() === "" ? prepared : current));
  }, [prepared]);
  const conflicts = files.filter((file) => file.group === "conflict").length;
  // A merge whose conflicts all went this branch's way changes no file, and is still a commit to make.
  const canCommit = busy === null && message.trim() !== "" && conflicts === 0 && operation?.kind !== "rebase" && (files.length > 0 || operation !== null);
  const unpublished = status.upstream === null && status.remote && status.hasHead;
  const canPush = !sent && status.branch !== null && status.behind === 0 && (status.ahead > 0 || unpublished);
  // One main button at the bottom: with nothing to commit, that is sending what is committed already.
  const pushNext = canPush && files.length === 0 && operation === null;
  const push = () => void act("push", () => shell().gitPush(room, repo));
  const composing = files.length > 0 || operation !== null || message.trim() !== "";
  const totals = useMemo(() => files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 }), [files]);
  const staged = files.filter((file) => file.staged);
  const unstagedOnly = files.some((file) => file.unstaged);

  const commitFiles = staged.length > 0 ? staged : files;
  const commitNow = (all: boolean) =>
    void act("commit", async () => {
      const sha = await shell().gitCommit(room, repo, message, all);
      setMessage("");
      // The person may be at another repository by now, where this one's box is no longer drawn.
      drafts.delete(draft);
      setDone(t("Committed {sha}", { sha }));
    });
  const commit = (all: boolean) => {
    if (all && running) setWarn({ kind: "commit", go: () => commitNow(true) });
    else commitNow(all);
  };
  // Another branch or new commits change files under the agent's hands.
  const moveFiles = (key: string, work: () => Promise<unknown>) => {
    const go = () => void act(key, work);
    if (running) setWarn({ kind: "files", go });
    else go();
  };

  return (
    <div className="flex flex-1 flex-col">
      <div className="mb-3 flex items-center gap-1.5 rounded-xl bg-foreground/[0.03] p-1 ring-1 ring-foreground/6 ring-inset">
        <BranchMenu
          room={room}
          repo={repo}
          current={status.branch}
          disabled={busy !== null}
          onSwitch={(branch) => moveFiles("branch", () => shell().gitSwitch(room, repo, branch.ref))}
          onCreate={(name) => void act("branch", () => shell().gitCreateBranch(room, repo, name))}
        />
        {busy === "branch" ? <Spinner className="size-3" /> : null}
        {status.ahead > 0 && !canPush ? (
          <span className="inline-flex items-center gap-0.5 font-mono text-2xs text-muted-foreground tabular-nums" title={t("{count} commits not pushed yet", { count: status.ahead })}>
            <ArrowUpIcon className="size-3" />
            {status.ahead}
          </span>
        ) : null}
        <span className="ms-auto flex shrink-0 items-center gap-0.5">
          {status.behind > 0 ? (
            <Button size="xs" variant="ghost-muted" disabled={busy !== null} title={t("{count} commits to pull", { count: status.behind })} onClick={() => moveFiles("pull", () => shell().gitPull(room, repo))}>
              {busy === "pull" ? <Spinner /> : <ArrowDownIcon />} {t("Pull")} <span className="font-mono text-2xs tabular-nums">{status.behind}</span>
            </Button>
          ) : canPush && !pushNext ? (
            <Button size="xs" variant="ghost-muted" disabled={busy !== null} title={unpublished ? t("Put this branch on the remote") : t("{count} commits not pushed yet", { count: status.ahead })} onClick={push}>
              {busy === "push" ? <Spinner /> : <ArrowUpIcon />} {unpublished ? t("Publish") : t("Push")} {unpublished ? null : <span className="font-mono text-2xs tabular-nums">{status.ahead}</span>}
            </Button>
          ) : null}
          <Menu>
            <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" title={t("More")} aria-label={t("More")} />}>
              {busy === "fetch" || busy === "stash" ? <Spinner /> : <EllipsisIcon />}
            </MenuTrigger>
            <MenuPopup align="end" className="min-w-52">
              <MenuItem onClick={() => setView({ tab: "history", path: null })}>
                <HistoryIcon /> {t("History")}
              </MenuItem>
              <MenuItem onClick={() => setView({ tab: "stashes", path: null })}>
                <LayersIcon /> {t("Stashes")}
              </MenuItem>
              <MenuSeparator />
              {files.length > 0 ? (
                <MenuItem disabled={busy !== null || conflicts > 0} title={t("Put every change aside, under the commit message if there is one")} onClick={() => moveFiles("stash", () => shell().gitStash(room, repo, message))}>
                  <ArchiveIcon /> {t("Stash")}
                </MenuItem>
              ) : null}
              <MenuItem disabled={busy !== null} title={t("Ask the remote for new commits and branches")} onClick={() => void act("fetch", () => shell().gitFetch(room, repo))}>
                <CloudDownloadIcon /> {t("Fetch")}
              </MenuItem>
              <MenuItem onClick={() => void changes.refresh()}>
                <RefreshCwIcon className={cn(loading && "animate-spin")} /> {t("Refresh")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </span>
      </div>

      {error ?? failure ? <Notice text={(error ?? failure)!} onDismiss={changes.dismiss} /> : null}

      {view.tab === "changes" ? null : (
        <div className="mb-2 flex items-center gap-1">
          <Button size="icon-xs" variant="ghost-muted" aria-label={t("Back")} onClick={() => setView({ tab: "changes", path: null })}>
            <ChevronLeftIcon />
          </Button>
          <h2 className="px-1 text-sm font-semibold">{view.tab === "history" ? t("History") : t("Stashes")}</h2>
        </div>
      )}

      {operation !== null && view.tab === "changes" ? (
        <p className="mb-2 rounded-lg bg-warning/10 px-2.5 py-2 text-xs text-pretty text-warning-foreground">
          {t(OPERATIONS[operation.kind])}{" "}
          {conflicts > 0
            ? t("{count} {count:file has|files have} conflicts: open one and choose what stays.", { count: conflicts })
            : operation.kind === "rebase"
              ? t("Continue it in a terminal, or ask the agent to.")
              : t("No conflicts are left. Commit to finish it.")}
        </p>
      ) : null}

      {view.tab === "history" ? (
        <CommitList changes={changes} repo={repo} status={status} onOpen={onOpen} />
      ) : view.tab === "stashes" ? (
        <StashList changes={changes} repo={repo} status={status} moveFiles={moveFiles} onOpen={onOpen} />
      ) : files.length === 0 ? (
        <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
          <CheckIcon className="mb-1 size-5 text-muted-foreground" />
          <p className="text-sm font-medium">{t("No changes")}</p>
          <p className="max-w-64 text-xs text-pretty text-muted-foreground">{status.hasHead ? t("Everything matches the last commit. Edits the agent makes show up here.") : t("Nothing to commit yet. Edits the agent makes show up here.")}</p>
        </div>
      ) : (
        <>
          <div className="mb-1 flex flex-wrap items-center gap-x-2 px-1">
            <p className="flex shrink-0 items-center gap-2 text-xs font-medium whitespace-nowrap text-muted-foreground">
              <span>{files.length === 1 ? t("1 file changed") : t("{count} files changed", { count: files.length })}</span>
              <DiffStats added={totals.added} removed={totals.removed} bar={false} />
            </p>
            <span className="ms-auto flex shrink-0 items-center">
              {unstagedOnly ? (
                <Button size="xs" variant="ghost-muted" disabled={busy !== null} onClick={() => void act("stage-all", () => shell().gitStage(room, repo, files.map((file) => file.path)))}>
                  {t("Stage all")}
                </Button>
              ) : (
                <Button size="xs" variant="ghost-muted" disabled={busy !== null} onClick={() => void act("unstage-all", () => shell().gitUnstage(room, repo, files.map((file) => file.path)))}>
                  {t("Unstage all")}
                </Button>
              )}
            </span>
          </div>
          {GROUPS.map((group) => {
            const inGroup = files.filter((file) => file.group === group.id);
            if (inGroup.length === 0) return null;
            return (
              <section key={group.id} className="mb-2">
                <p className="px-1 py-1 text-2xs font-medium text-muted-foreground">
                  {t(group.label)} <span className="tabular-nums">{inGroup.length}</span>
                </p>
                {inGroup.map((file) => (
                  <FileRow
                    key={file.path}
                    file={file}
                    busy={busy === file.path}
                    disabled={busy !== null}
                    onOpen={() => onOpen(file.path, null)}
                    onToggleStage={() => toggleStage(changes, file)}
                    onDiscard={() => changes.setDiscard({ file, hunk: null })}
                  />
                ))}
              </section>
            );
          })}
        </>
      )}

      {view.tab !== "changes" || !(composing || pushNext || done !== null || last?.undo === true) ? null : (
        <div className="sticky -bottom-3 -mx-3 mt-auto -mb-3 border-t bg-card/95 px-3 pt-3 pb-3 backdrop-blur-sm @4xl:bg-sidebar/95">
          {last !== null && last.undo ? (
            <div className="mb-2 flex items-center gap-1.5 text-2xs text-muted-foreground">
              <button type="button" className="min-w-0 truncate rounded hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" title={last.subject} onClick={() => onOpen(null, last.sha)}>
                {last.subject || t("No message")}
              </button>
              <span className="shrink-0">{agoPhrase(last.at)}</span>
              <Button
                size="xs"
                variant="ghost-muted"
                className="ms-auto h-5 px-1.5 text-2xs sm:h-5 sm:text-2xs"
                disabled={busy !== null}
                title={t("Takes the last commit back; its changes stay, staged")}
                onClick={() =>
                  void act("undo", async () => {
                    const old = await shell().gitUndoCommit(room, repo, last.sha);
                    setMessage((current) => (current.trim() === "" ? old : `${old}\n\n${current}`));
                  })
                }
              >
                {busy === "undo" ? <Spinner /> : null} {t("Undo commit")}
              </Button>
            </div>
          ) : null}
          {composing ? <div className="rounded-xl bg-background ring-1 ring-input transition-[box-shadow] duration-200 focus-within:ring-2 focus-within:ring-ring">
            <textarea
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && canCommit) {
                  event.preventDefault();
                  commit(staged.length === 0);
                }
              }}
              rows={3}
              spellCheck
              aria-label={t("Commit message")}
              placeholder={t("Commit message")}
              className="block max-h-40 min-h-16 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-xs leading-relaxed text-foreground outline-none [field-sizing:content] placeholder:text-placeholder"
            />
            <div className="flex items-center px-1.5 pb-1.5">
              <Button size="xs" variant="ghost-muted" disabled={files.length === 0} onClick={() => setMessage(suggestMessage(commitFiles))} title={t("Writes a message from the changed files")}>
                <WandSparklesIcon /> {t("Write it for me")}
              </Button>
            </div>
          </div> : null}
          <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5 empty:hidden">
            {composing ? <Button size="sm" variant="ghost-muted" disabled={files.length === 0 || running} title={running ? t("Wait for the agent to finish") : t("The agent reviews these changes and reports what it finds. Nothing is changed.")} onClick={onReview}>
              <ScanSearchIcon /> {t("Review")}
            </Button> : null}
            {done ? <p className="min-w-0 truncate text-2xs text-success-foreground">{done}</p> : null}
            {composing || pushNext ? <span className="ms-auto" /> : null}
            {staged.length > 0 && unstagedOnly ? (
              <Button size="sm" variant="ghost-muted" disabled={!canCommit} onClick={() => commit(true)}>
                {t("Commit all")}
              </Button>
            ) : null}
            {!composing ? (
              pushNext ? (
                <Button size="sm" disabled={busy !== null} title={unpublished ? t("Put this branch on the remote") : t("{count} commits not pushed yet", { count: status.ahead })} onClick={push}>
                  {busy === "push" ? <Spinner /> : <ArrowUpIcon />} {unpublished ? t("Publish") : t("Push")} {unpublished ? null : <span className="tabular-nums">{status.ahead}</span>}
                </Button>
              ) : null
            ) : <Button size="sm" disabled={!canCommit} onClick={() => commit(staged.length === 0)}>
              {busy === "commit" ? <Spinner /> : null}
              {staged.length > 0 ? t("Commit {count} staged", { count: staged.length }) : t("Commit all")}
            </Button>}
          </div>
        </div>
      )}

      <Dialog open={warn !== null} onOpenChange={(open) => !open && setWarn(null)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{warn?.kind === "files" ? t("Change the files while the agent works?") : t("Commit while the agent works?")}</DialogTitle>
            <DialogDescription>
              {warn?.kind === "files"
                ? t("The agent is still running. The files of this repository change under its hands, and it may go on from what it read before.")
                : t("The agent is still running and may be partway through editing these files. The commit takes every change as it is right now.")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" autoFocus onClick={() => setWarn(null)}>
              {t("Wait")}
            </Button>
            <Button
              onClick={() => {
                warn?.go();
                setWarn(null);
              }}
            >
              {warn?.kind === "files" ? t("Go on anyway") : t("Commit all anyway")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

/** Stages a file, or takes it out again when all of it is staged. */
export function toggleStage(changes: Changes, file: ChangedFile): void {
  const { room, active, act } = changes;
  if (active === null) return;
  void act(file.path, () => (file.staged && !file.unstaged ? shell().gitUnstage(room, active.path, [file.path]) : shell().gitStage(room, active.path, [file.path])));
}

/** Asks before a file or a hunk is thrown away, whichever of the two views it was asked in. */
export function DiscardDialog({ changes }: { changes: Changes }) {
  const { room, active, discard, setDiscard, act } = changes;
  const name = discard === null ? "" : baseName(discard.file.path);
  const deletes = discard !== null && discard.hunk === null && (discard.file.group === "untracked" || (discard.file.group === "added" && !discard.file.from));
  return (
    <Dialog open={discard !== null} onOpenChange={(open) => !open && setDiscard(null)}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{discard?.hunk != null ? t("Discard this change?") : deletes ? t("Delete {name}?", { name }) : t("Discard changes to {name}?", { name })}</DialogTitle>
          <DialogDescription>
            {discard?.hunk != null
              ? t("These lines in {name} go back to how the last commit has them. This can't be undone.", { name })
              : deletes
                ? t("This file is new and not committed, so discarding deletes it from your computer. This can't be undone.")
                : t("The file goes back to how the last commit has it, staged changes included. This can't be undone.")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setDiscard(null)}>
            {t("Cancel")}
          </Button>
          <Button
            variant="destructive"
            autoFocus
            onClick={() => {
              if (discard === null || active === null) return;
              const { file, hunk } = discard;
              setDiscard(null);
              void act(file.path, () => (hunk === null ? shell().gitDiscardFile(room, active.path, file.path) : shell().gitDiscardHunk(room, active.path, file.path, hunk)));
            }}
          >
            {deletes ? t("Delete file") : t("Discard")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function StageBox({ file, busy, disabled, onToggle }: { file: ChangedFile; busy: boolean; disabled: boolean; onToggle: () => void }) {
  const state = file.staged && !file.unstaged ? "true" : file.staged ? "mixed" : "false";
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={state}
      aria-label={file.group === "conflict" ? t("Mark {name} as resolved", { name: baseName(file.path) }) : state === "true" ? t("Unstage {name}", { name: baseName(file.path) }) : t("Stage {name}", { name: baseName(file.path) })}
      title={file.group === "conflict" ? t("Mark as resolved") : state === "true" ? t("Staged") : state === "mixed" ? t("Partly staged") : t("Stage")}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center rounded-[4px] ring-1 transition-colors duration-150 ring-inset focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60",
        state === "false" ? "ring-foreground/25 hover:ring-foreground/50" : "bg-foreground text-background ring-foreground",
      )}
    >
      {busy ? <Spinner className="size-2.5" /> : state === "true" ? <CheckIcon className="size-2.5" strokeWidth={3} /> : state === "mixed" ? <MinusIcon className="size-2.5" strokeWidth={3} /> : null}
    </button>
  );
}

function FileRow({ file, busy, disabled, onOpen, onToggleStage, onDiscard }: { file: ChangedFile; busy: boolean; disabled: boolean; onOpen: () => void; onToggleStage: () => void; onDiscard: () => void }) {
  const slash = file.path.lastIndexOf("/");
  return (
    <div className="group flex items-center gap-1.5 rounded-lg ps-1 pe-1 transition-colors duration-150 hover:bg-accent/60">
      <StageBox file={file} busy={busy} disabled={disabled} onToggle={onToggleStage} />
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" title={file.from ? `${file.from} → ${file.path}` : file.path}>
        <span className={cn("min-w-0 flex-1 truncate font-mono text-xs", file.group === "deleted" && "text-muted-foreground line-through decoration-foreground/30")}>
          <span className="text-foreground">{baseName(file.path)}</span>
          {slash > 0 ? <span className="ms-1.5 text-2xs text-muted-foreground">{file.path.slice(0, slash)}</span> : null}
        </span>
        {file.binary ? <span className="shrink-0 text-2xs text-muted-foreground">{t("binary")}</span> : <DiffStats added={file.added} removed={file.removed} />}
      </button>
      <Button
        size="icon-xs"
        variant="ghost-destructive"
        disabled={disabled}
        title={t("Discard changes")}
        aria-label={t("Discard changes to {name}", { name: baseName(file.path) })}
        onClick={onDiscard}
        className="opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
      >
        <Undo2Icon />
      </Button>
    </div>
  );
}

export function Notice({ text, onDismiss }: { text: string; onDismiss?: () => void }) {
  return (
    <div role="alert" className="mb-3 flex items-start gap-2 rounded-lg bg-destructive/8 px-2.5 py-2 text-xs text-destructive-foreground">
      <p className="min-w-0 flex-1 break-words">{text}</p>
      {onDismiss ? (
        <button type="button" aria-label={t("Dismiss")} onClick={onDismiss} className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100">
          <XIcon className="size-3" />
        </button>
      ) : null}
    </div>
  );
}
