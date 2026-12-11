// What the agent (or anyone) changed in a hosted session's folder, read from git. The folder may hold
// several repositories: the tab works in one at a time, and shows its branch, the changed files grouped
// by kind with their line counts, each file's diff, and a commit box.
// Discarding always asks first; nothing here pushes, resets hard or cleans.
import type { FeedItem } from "@plural/client";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, CloudDownloadIcon, FolderGit2Icon, MinusIcon, RefreshCwIcon, Undo2Icon, WandSparklesIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { shell, reason, type ChangedFile, type ChangeGroup, type GitStatus, type Repository } from "~/platform";
import { DiffStats, DiffView, parseDiff } from "../chat/DiffView";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { BranchMenu, RepositoryMenu } from "./RepositoryMenus";

const GROUPS: { id: ChangeGroup; label: string }[] = [
  { id: "modified", label: "Modified" },
  { id: "added", label: "Added" },
  { id: "deleted", label: "Deleted" },
  { id: "untracked", label: "Untracked" },
];

type Confirm = { kind: "file"; file: ChangedFile } | { kind: "hunk"; file: ChangedFile; hunk: string };

function baseName(path: string): string {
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
  const verb = (group: ChangeGroup) => (group === "deleted" ? "Remove" : group === "modified" ? "Update" : "Add");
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

/** The finished tool runs in the feed; a new one means the agent may have changed files. */
function finishedTools(items: FeedItem[]): number {
  let count = 0;
  for (const item of items) if (item.kind === "tool" && item.status !== "running") count++;
  return count;
}

// What a room's tab was left at, kept while the window is open: the repository, and each one's unsent message.
const chosen = new Map<string, string>();
const drafts = new Map<string, string>();

/** The repository to show: the one already shown while it is there, else the first with changes. */
export function pickRepository(repositories: Repository[], shown: string | null): Repository | null {
  return repositories.find((item) => item.path === shown) ?? repositories.find((item) => item.changed > 0) ?? repositories[0] ?? null;
}

/** Runs when the tab opens, when the window comes back into focus, and after each tool run the agent finishes. */
function useFreshGit(refresh: () => Promise<void>, finished: number) {
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), finished === 0 ? 0 : 400);
    return () => window.clearTimeout(timer);
  }, [refresh, finished]);
  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);
}

export function ChangesTab({ room, items, running }: { room: string; items: FeedItem[]; running: boolean }) {
  const [repositories, setRepositories] = useState<Repository[] | null>(null);
  const [shown, setShown] = useState<string | null>(() => chosen.get(room) ?? null);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const show = useCallback(
    (path: string) => {
      chosen.set(room, path);
      setShown(path);
    },
    [room],
  );
  const refresh = useCallback(async () => {
    const mine = ++sequence.current;
    try {
      const next = await shell().gitRepositories(room);
      if (mine !== sequence.current) return;
      setRepositories(next);
      setError(null);
      // Held from here on, so a repository that gets its first change does not take the tab over.
      const picked = pickRepository(next, chosen.get(room) ?? null);
      if (picked !== null) show(picked.path);
    } catch (caught) {
      if (mine === sequence.current) setError(reason(caught));
    }
  }, [room, show]);
  const finished = finishedTools(items);
  useFreshGit(refresh, finished);

  if (repositories === null) {
    return error ? <Notice tone="error" text={error} /> : <div className="flex justify-center py-8 text-muted-foreground"><Spinner /></div>;
  }
  const active = pickRepository(repositories, shown);
  if (active === null) return <NoRepository onCheck={refresh} />;
  return (
    <div className="flex min-h-full flex-col">
      {repositories.length > 1 ? (
        <div className="mb-1.5 rounded-xl bg-foreground/[0.03] p-1 ring-1 ring-foreground/6 ring-inset">
          <RepositoryMenu repositories={repositories} active={active} onPick={show} onOpen={() => void refresh()} />
        </div>
      ) : null}
      <RepositoryChanges key={active.path} room={room} repo={active.path} finished={finished} running={running} onChanged={refresh} />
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

function RepositoryChanges({ room, repo, finished, running, onChanged }: { room: string; repo: string; finished: number; running: boolean; onChanged: () => Promise<void> }) {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Why the last action failed. Apart from `error`, which the refresh after every action clears.
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ path: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [discardingHunk, setDiscardingHunk] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const draft = `${room}/${repo}`;
  const [message, setMessage] = useState(() => drafts.get(draft) ?? "");
  useEffect(() => void drafts.set(draft, message), [draft, message]);
  const [done, setDone] = useState<string | null>(null);
  // Committing everything, or changing the files on disk, while the agent still edits would catch its half-done
  // work: ask first.
  const [warn, setWarn] = useState<{ kind: "commit" | "files"; go: () => void } | null>(null);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;

  const loadDiff = useCallback(
    async (path: string) => {
      try {
        const text = await shell().gitDiff(room, repo, path);
        if (selectedRef.current === path) setDiff({ path, text });
      } catch (caught) {
        if (selectedRef.current === path) setDiff({ path, text: "" });
        setFailure(reason(caught));
      }
    },
    [room, repo],
  );

  // Refreshes overlap (focus, a finished tool, an action); only the latest one may land.
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++sequence.current;
    setLoading(true);
    try {
      const next = await shell().gitStatus(room, repo);
      if (mine !== sequence.current) return;
      setStatus(next);
      setError(null);
      const path = selectedRef.current;
      if (path !== null) {
        if (next.repo && next.files.some((file) => file.path === path)) void loadDiff(path);
        else {
          setSelected(null);
          setDiff(null);
        }
      }
    } catch (caught) {
      if (mine === sequence.current) setError(reason(caught));
    } finally {
      if (mine === sequence.current) setLoading(false);
    }
  }, [room, repo, loadDiff]);
  useFreshGit(refresh, finished);
  useEffect(() => {
    if (done === null) return;
    const timer = window.setTimeout(() => setDone(null), 4000);
    return () => window.clearTimeout(timer);
  }, [done]);

  const act = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    setFailure(null);
    try {
      await work();
    } catch (caught) {
      setFailure(reason(caught));
    } finally {
      setBusy(null);
      await Promise.all([refresh(), onChanged()]);
    }
  };

  const select = (path: string) => {
    if (selected === path) {
      setSelected(null);
      setDiff(null);
      return;
    }
    setSelected(path);
    setDiff(null);
    void loadDiff(path);
  };

  const files = status?.repo ? status.files : [];
  const totals = useMemo(() => files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 }), [files]);
  const staged = files.filter((file) => file.staged);
  const unstagedOnly = files.some((file) => file.unstaged);

  if (status === null) {
    return error ? <Notice tone="error" text={error} /> : <div className="flex justify-center py-8 text-muted-foreground"><Spinner /></div>;
  }

  if (!status.repo) return <NoRepository onCheck={onChanged} />;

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
        {status.ahead > 0 ? (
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
          ) : (
            <Button size="xs" variant="ghost-muted" disabled={busy !== null} title={t("Ask the remote for new commits and branches")} onClick={() => void act("fetch", () => shell().gitFetch(room, repo))}>
              {busy === "fetch" ? <Spinner /> : <CloudDownloadIcon />} {t("Fetch")}
            </Button>
          )}
          <Button size="icon-xs" variant="ghost-muted" title={t("Refresh")} aria-label={t("Refresh")} onClick={() => void Promise.all([refresh(), onChanged()])}>
            <RefreshCwIcon className={cn(loading && "animate-spin")} />
          </Button>
        </span>
      </div>

      {error ? <Notice tone="error" text={error} onDismiss={() => setError(null)} /> : null}
      {failure ? <Notice tone="error" text={failure} onDismiss={() => setFailure(null)} /> : null}

      {files.length === 0 ? (
        <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
          <CheckIcon className="mb-1 size-5 text-muted-foreground" />
          <p className="text-sm font-medium">{t("No changes")}</p>
          <p className="max-w-64 text-xs text-pretty text-muted-foreground">{status.hasHead ? t("Everything matches the last commit. Edits the agent makes show up here.") : t("Nothing to commit yet. Edits the agent makes show up here.")}</p>
        </div>
      ) : (
        <>
          <div className="mb-1 flex items-center justify-between gap-2 px-1">
            <p className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
              <span>{files.length === 1 ? t("1 file changed") : t("{count} files changed", { count: files.length })}</span>
              <DiffStats added={totals.added} removed={totals.removed} />
            </p>
            {unstagedOnly ? (
              <Button size="xs" variant="ghost-muted" disabled={busy !== null} onClick={() => void act("stage-all", () => shell().gitStage(room, repo, files.map((file) => file.path)))}>
                {t("Stage all")}
              </Button>
            ) : (
              <Button size="xs" variant="ghost-muted" disabled={busy !== null} onClick={() => void act("unstage-all", () => shell().gitUnstage(room, repo, files.map((file) => file.path)))}>
                {t("Unstage all")}
              </Button>
            )}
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
                  <div key={file.path}>
                    <FileRow
                      file={file}
                      open={selected === file.path}
                      busy={busy === file.path}
                      disabled={busy !== null}
                      onOpen={() => select(file.path)}
                      onToggleStage={() => void act(file.path, () => (file.staged && !file.unstaged ? shell().gitUnstage(room, repo, [file.path]) : shell().gitStage(room, repo, [file.path])))}
                      onDiscard={() => setConfirm({ kind: "file", file })}
                    />
                    {selected === file.path ? (
                      diff?.path === file.path ? (
                        file.binary ? (
                          <p className="mx-1 my-1.5 rounded-lg bg-foreground/[0.03] px-3 py-3 text-center text-xs text-muted-foreground">{t("Binary file, no preview")}</p>
                        ) : diff.text.trim() === "" ? (
                          <p className="mx-1 my-1.5 rounded-lg bg-foreground/[0.03] px-3 py-3 text-center text-xs text-muted-foreground">{t("No line changes to show")}</p>
                        ) : (
                          <DiffView
                            text={diff.text}
                            fallbackPath={file.path}
                            className="mx-0.5 mt-1 mb-2"
                            bodyClassName="max-h-[26rem]"
                            discarding={discardingHunk}
                            onDiscardHunk={file.group === "untracked" || file.group === "added" ? undefined : (hunk) => setConfirm({ kind: "hunk", file, hunk })}
                          />
                        )
                      ) : (
                        <div className="flex justify-center py-4 text-muted-foreground">
                          <Spinner />
                        </div>
                      )
                    ) : null}
                  </div>
                ))}
              </section>
            );
          })}
        </>
      )}

      <div className="sticky bottom-0 -mx-3 mt-auto -mb-3 border-t bg-card/95 px-3 pt-3 pb-3 backdrop-blur-sm @4xl:bg-sidebar/95">
        <div className="rounded-xl bg-background ring-1 ring-input transition-[box-shadow] duration-200 focus-within:ring-2 focus-within:ring-ring">
          <textarea
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && message.trim() && files.length > 0) {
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
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          {done ? <p className="min-w-0 truncate text-2xs text-success-foreground">{done}</p> : null}
          <span className="ms-auto" />
          {staged.length > 0 && unstagedOnly ? (
            <Button size="sm" variant="ghost-muted" disabled={busy !== null || !message.trim()} onClick={() => commit(true)}>
              {t("Commit all")}
            </Button>
          ) : null}
          <Button size="sm" disabled={busy !== null || files.length === 0 || !message.trim()} onClick={() => commit(staged.length === 0)}>
            {busy === "commit" ? <Spinner /> : null}
            {staged.length > 0 ? t("Commit {count} staged", { count: staged.length }) : t("Commit all")}
          </Button>
        </div>
      </div>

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

      <Dialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogPopup className="max-w-sm">
          {confirm ? (
            <>
              <DialogHeader>
                <DialogTitle>{confirm.kind === "hunk"
                    ? t("Discard this change?")
                    : confirm.file.group === "untracked" || (confirm.file.group === "added" && !confirm.file.from)
                      ? t("Delete {name}?", { name: baseName(confirm.file.path) })
                      : t("Discard changes to {name}?", { name: baseName(confirm.file.path) })}</DialogTitle>
                <DialogDescription>
                  {confirm.kind === "hunk"
                    ? t("These lines in {name} go back to how the last commit has them. This can't be undone.", { name: baseName(confirm.file.path) })
                    : confirm.file.group === "untracked" || (confirm.file.group === "added" && !confirm.file.from)
                      ? t("This file is new and not committed, so discarding deletes it from your computer. This can't be undone.")
                      : t("The file goes back to how the last commit has it, staged changes included. This can't be undone.")}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setConfirm(null)}>
                  {t("Cancel")}
                </Button>
                <Button
                  variant="destructive"
                  autoFocus
                  onClick={() => {
                    const current = confirm;
                    setConfirm(null);
                    if (current.kind === "file") {
                      void act(current.file.path, () => shell().gitDiscardFile(room, repo, current.file.path));
                    } else {
                      setDiscardingHunk(diff?.path === current.file.path ? parseDiff(diff.text).hunks.indexOf(current.hunk) : null);
                      void act(current.file.path, () => shell().gitDiscardHunk(room, repo, current.file.path, current.hunk)).finally(() => setDiscardingHunk(null));
                    }
                  }}
                >
                  {confirm.kind === "file" && (confirm.file.group === "untracked" || confirm.file.group === "added") ? t("Delete file") : t("Discard")}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function FileRow({ file, open, busy, disabled, onOpen, onToggleStage, onDiscard }: { file: ChangedFile; open: boolean; busy: boolean; disabled: boolean; onOpen: () => void; onToggleStage: () => void; onDiscard: () => void }) {
  const slash = file.path.lastIndexOf("/");
  const state = file.staged && !file.unstaged ? "true" : file.staged ? "mixed" : "false";
  return (
    <div className={cn("group flex items-center gap-1.5 rounded-lg ps-1 pe-1 transition-colors duration-150", open ? "bg-accent" : "hover:bg-accent/60")}>
      <button
        type="button"
        role="checkbox"
        aria-checked={state}
        aria-label={state === "true" ? t("Unstage {name}", { name: baseName(file.path) }) : t("Stage {name}", { name: baseName(file.path) })}
        title={state === "true" ? t("Staged") : state === "mixed" ? t("Partly staged") : t("Stage")}
        disabled={disabled}
        onClick={onToggleStage}
        className={cn(
          "flex size-3.5 shrink-0 items-center justify-center rounded-[4px] ring-1 transition-colors duration-150 ring-inset focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60",
          state === "false" ? "ring-foreground/25 hover:ring-foreground/50" : "bg-foreground text-background ring-foreground",
        )}
      >
        {busy ? <Spinner className="size-2.5" /> : state === "true" ? <CheckIcon className="size-2.5" strokeWidth={3} /> : state === "mixed" ? <MinusIcon className="size-2.5" strokeWidth={3} /> : null}
      </button>
      <button type="button" onClick={onOpen} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" title={file.from ? `${file.from} → ${file.path}` : file.path}>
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

function Notice({ tone, text, onDismiss }: { tone: "error"; text: string; onDismiss?: () => void }) {
  return (
    <div role="alert" className={cn("mb-3 flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs", tone === "error" && "bg-destructive/8 text-destructive-foreground")}>
      <p className="min-w-0 flex-1 break-words">{text}</p>
      {onDismiss ? (
        <button type="button" aria-label={t("Dismiss")} onClick={onDismiss} className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100">
          <XIcon className="size-3" />
        </button>
      ) : null}
    </div>
  );
}
