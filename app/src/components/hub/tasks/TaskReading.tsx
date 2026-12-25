// A colleague's work, read in their channel (ADR 0060): by the chapters they sent with it, or file by file. The code
// comes from the pushed branch and nothing of it runs; what is said about it goes to the pull request.
import { DaemonError, type TeamTask } from "@plural/client";
import { CheckIcon, FolderIcon, GitPullRequestIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "~/i18n";
import type { Piece, Story } from "~/lib/chapters";
import { isRead } from "~/lib/chapters";
import { hasLines, toSend } from "~/lib/remarks";
import { cloneChoice, likelyFolder, rememberClone, repoName } from "~/lib/tasks";
import { isMacPlatform } from "~/lib/utils";
import { daemon, folderName } from "~/platform";
import { hub } from "~/state/hub";
import { useTaskReading, type ReadTask } from "~/state/taskReading";
import { Contents, nextUnread, Overview, Reading, sectionsOf, type Place, type Section } from "../../canvas/StoryView";
import { Button } from "../../ui/button";
import { Segmented } from "../../ui/segmented";
import { Spinner } from "../../ui/spinner";
import type { ChatPeople } from "../ChannelChat";
import { PersonAvatar } from "../people";
import { once, personName, taskProblem } from "./parts";

/** One file after another, for work that has no story or for who reads that way. */
export function filesOf(pieces: readonly Piece[]): Section[] {
  const found = new Map<string, Piece[]>();
  for (const piece of pieces) found.set(piece.file.path, [...(found.get(piece.file.path) ?? []), piece]);
  return [...found].map(([path, own]) => ({ id: `file ${path}`, title: folderName(path), text: path, line: "", pieces: own, number: null }));
}

export function TaskReading({ task: given, people, folders, pickFolder, read, tasksAt, onClose }: {
  task: TeamTask;
  people: ChatPeople;
  folders: string[];
  pickFolder: () => Promise<string | null>;
  read: ReadTask;
  /** Changes when something happened to the organization's tasks. */
  tasksAt: number;
  onClose: () => void;
}) {
  const [task, setTask] = useState(given);
  // The work may be sent again while it is read, and this person asked once more: the buttons follow the task as it is now.
  useEffect(() => {
    let current = true;
    hub().task(given.id).then((now) => void (current && setTask(now)), () => undefined);
    return () => {
      current = false;
    };
  }, [given.id, tasksAt]);
  const repo = task.repo ?? "";
  const kept = cloneChoice(repo);
  const [folder, setFolder] = useState(() => likelyFolder(repo, kept?.folder, folders));
  const [attempt, setAttempt] = useState(0);
  const state = useTaskReading(task, folder, attempt, tasksAt, read);
  const { work, story, drafts } = state;
  const [byFile, setByFile] = useState(false);
  const [at, setAt] = useState<string | null>(null);
  const [busy, setBusy] = useState<"changes" | "good" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<"changes" | "good" | null>(null);
  const page = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (work !== null && folder !== null) rememberClone(repo, { folder, mode: kept?.mode ?? (isMacPlatform() ? "sandbox" : "default") });
  }, [work]);
  const files = byFile || story === null;
  const sections = useMemo(() => (files ? filesOf(work?.pieces ?? []) : sectionsOf(state)), [files, work, state.told, story]);
  const open = sections.find((section) => section.id === at) ?? (files ? (sections[0] ?? null) : null);
  useEffect(() => {
    page.current?.scrollTo({ top: 0 });
  }, [open?.id]);

  const taker = personName(people, task.taken_by ?? "");
  const asked = task.reviewer === people.me;
  const pick = () => void pickFolder().then((found) => {
    if (found === null) return;
    setFolder(found);
    setAttempt((count) => count + 1);
  });
  const looked = async () => void (asked && (await hub().actOnTask(task.id, { verb: "reviewed" }, once())));
  const send = async () => {
    if (work === null) return;
    setBusy("changes");
    setProblem(null);
    try {
      await daemon().remarkOnTask(task.id, work.head, toSend(drafts, work.pieces));
      state.setDrafts([]);
      setSaid("changes");
      // The remarks are there whatever the task says of who has looked.
      await looked().catch(() => undefined);
    } catch (error) {
      setProblem(taskProblem(error));
    } finally {
      setBusy(null);
    }
  };
  const good = async () => {
    setBusy("good");
    setProblem(null);
    try {
      // Only what was on the screen is said to be good.
      if (await state.check()) return;
      await looked();
      setSaid("good");
    } catch (error) {
      setProblem(taskProblem(error));
    } finally {
      setBusy(null);
    }
  };

  const remarks = task.pull_request == null ? null : {
    drafts,
    onAdd: (place: Place, text: string) => {
      const chapter = "chapter" in place;
      const path = chapter ? (open?.pieces.find((piece) => piece.hunk !== null)?.file.path ?? place.paths[0]!) : place.path;
      state.setDrafts([...drafts, { id: once(), path, line: chapter ? null : place.line, chapter: chapter ? place.chapter : null, text }]);
    },
    onRemove: (id: string) => state.setDrafts(drafts.filter((draft) => draft.id !== id)),
  };

  let body: React.ReactNode;
  if (said !== null) {
    body = (
      <Middle>
        <span className="flex size-9 items-center justify-center rounded-full bg-success/16 text-success-foreground"><CheckIcon className="size-5" aria-hidden /></span>
        <p className="font-display text-lg font-semibold" role="status">{said === "good" ? t("{name} sees that you looked at it", { name: taker }) : t("Your remarks are on the pull request")}</p>
        <p className="max-w-sm text-sm text-pretty text-muted-foreground">{said === "good" ? t("This does not approve the pull request on GitHub.") : t("{name} gets them in the session where the work was done.", { name: taker })}</p>
        <Button className="mt-2" onClick={onClose}>{t("Back to the tasks")}</Button>
      </Middle>
    );
  } else if (folder === null || state.error !== null) {
    // The engine forgets the folders it named when it starts anew: asked again, as for a first time.
    const asks = folder === null || (state.error instanceof DaemonError && state.error.code === "unknown_folder");
    const again = state.error instanceof DaemonError && !["unknown_folder", "other_repository", "not_a_repository", "runs_programs"].includes(state.error.code);
    body = (
      <Middle>
        <p className="font-display text-lg font-semibold text-balance">{asks ? t("Where is your clone of {repository}?", { repository: repoName(repo) }) : t("The change could not be opened")}</p>
        {asks ? <p className="max-w-sm text-sm text-pretty text-muted-foreground">{t("The branch is fetched into it to be read. Your files and your branch stay as they are.")}</p> : <p role="alert" className="max-w-sm text-sm text-pretty text-destructive-foreground">{taskProblem(state.error)}</p>}
        <div className="mt-2 flex gap-2">
          {folder !== null && again ? <Button onClick={() => setAttempt((count) => count + 1)}>{t("Try again")}</Button> : null}
          <Button variant={folder !== null && again ? "outline" : "default"} onClick={pick}><FolderIcon /> {t("Choose a folder…")}</Button>
        </div>
      </Middle>
    );
  } else if (work === null) {
    body = (
      <Middle>
        <Spinner />
        <p className="mt-1 text-sm text-muted-foreground" role="status">{t("Getting the branch from the remote…")}</p>
      </Middle>
    );
  } else if (work.pieces.length === 0) {
    body = <Middle><p className="text-sm font-medium">{t("No changes")}</p></Middle>;
  } else {
    const chapters = sections.filter((section) => section.id !== "quiet");
    const done = open !== null && isRead(open.pieces, state.isRead);
    const next = open === null ? null : nextUnread(sections, open.id, state.isRead);
    const news = state.fresh.size === 0 ? null : (
      <p role="status" className="mb-5 max-w-2xl rounded-lg bg-warning-surface px-3 py-2 text-sm text-pretty text-warning-foreground">
        {t("{name} sent more after you had read some of it. Only what changed is to be read again, your other marks are as they were.", { name: taker })}
      </p>
    );
    body = (
      <div className="flex min-h-0 flex-1 flex-col @2xl/canvas:flex-row">
        <Contents sections={sections} open={open?.id ?? null} read={state.isRead} fresh={state.fresh} overview={!files} onOpen={setAt}>
          <p aria-live="polite">{t("Read: {read} of {count}", { read: chapters.filter((section) => isRead(section.pieces, state.isRead)).length, count: chapters.length })}</p>
          {files ? (story === null ? <p>{t("{name} sent no chapters with this work.", { name: taker })}</p> : null) : state.told.untold.length === 0 ? <p>{t("All of the change is here, nothing is left out.")}</p> : null}
        </Contents>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {open === null ? (
            <div ref={page} className="min-h-0 flex-1 overflow-y-auto px-5 py-6 select-text @2xl/canvas:px-8">
              {news}
              <Overview story={story as Story} changed={state.told.changed} sections={chapters} read={state.isRead} onOpen={setAt} />
            </div>
          ) : (
            <Reading key={open.id} section={open} page={page} news={open.pieces.some((piece) => state.fresh.has(piece.key)) ? news : null} remarks={remarks === null || !hasLines(open.pieces) ? null : remarks} whole={!files}>
              {done ? <Button variant="ghost" onClick={() => state.mark(open.pieces, false)}>{t("Mark as not read")}</Button> : null}
              <Button
                variant="outline"
                onClick={() => {
                  if (!done) state.mark(open.pieces, true);
                  setAt(next);
                }}
              >
                {done ? (next === null ? t("To the beginning") : t("Next")) : next === null ? t("Mark as read") : t("Mark as read, next")}
              </Button>
            </Reading>
          )}
          {state.newer ? (
            <p role="status" className="flex flex-wrap items-center gap-2 border-t bg-warning-surface px-5 py-2 text-sm text-warning-foreground @2xl/canvas:px-8">
              <span className="min-w-0 flex-1 text-pretty">{t("{name} sent the work again. This is what was there before.", { name: taker })}</span>
              <Button size="sm" onClick={() => setAttempt((count) => count + 1)}>{t("Show the latest")}</Button>
            </p>
          ) : null}
          {problem !== null ? <p role="alert" className="border-t px-5 py-2 text-sm text-destructive-foreground @2xl/canvas:px-8">{problem}</p> : null}
          <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t px-5 py-2.5 @2xl/canvas:px-8">
            <p className="min-w-0 flex-1 basis-60 text-sm text-pretty text-muted-foreground">
              {drafts.length > 0 ? t("{count} {count:remark|remarks} not sent yet", { count: drafts.length }) : remarks !== null ? t("Press a line's number to say something about it. The code is only read, nothing of it runs.") : t("The code is only read, nothing of it runs on this computer.")}
            </p>
            {remarks === null ? null : (
              <Button variant={drafts.length > 0 ? "default" : "outline"} disabled={busy !== null || drafts.length === 0} title={drafts.length === 0 ? t("Write first what has to change") : undefined} onClick={() => void send()}>
                {busy === "changes" ? <Spinner size="sm" /> : null} {asked ? t("Needs changes") : t("Send the remarks")}
              </Button>
            )}
            {asked ? (
              <Button variant={drafts.length > 0 ? "outline" : "default"} disabled={busy !== null || drafts.length > 0} title={drafts.length > 0 ? t("Send your remarks or remove them first") : undefined} onClick={() => void good()}>
                {busy === "good" ? <Spinner size="sm" /> : null} {t("All good")}
              </Button>
            ) : null}
          </footer>
        </div>
      </div>
    );
  }

  return (
    <div className="@container/canvas flex min-h-0 flex-1 flex-col">
      <header className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-3 border-b px-4">
        <h1 className="min-w-0 truncate text-sm font-semibold" title={task.title}>{task.title}</h1>
        {said === null && work !== null && story !== null ? (
          <div className="no-drag shrink-0 [&_[role=radio]]:flex-auto">
            <Segmented label={t("How to read the changes")} value={byFile ? "files" : "chapters"} options={[{ id: "chapters", label: t("By chapter") }, { id: "files", label: t("By file") }]} onChange={(id) => { setByFile(id === "files"); setAt(null); }} />
          </div>
        ) : null}
        <span className="grow" />
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground phone:hidden">
          <PersonAvatar profile={people.profiles[task.taken_by ?? ""]} account={task.taken_by ?? ""} name={taker} size={20} />
          {asked ? t("{name} asks you to look at the work", { name: taker }) : taker}
        </span>
        {task.pull_request ? (
          <a href={task.pull_request} target="_blank" rel="noopener noreferrer" className="no-drag flex shrink-0 items-center gap-1 text-xs text-primary hover:underline">
            <GitPullRequestIcon className="size-3.5" /> {t("Pull request")}
          </a>
        ) : null}
        <Button size="icon-sm" variant="ghost" className="no-drag" title={t("Back to the tasks")} aria-label={t("Back to the tasks")} onClick={onClose}><XIcon /></Button>
      </header>
      {body}
    </div>
  );
}

function Middle({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-8 pb-10 text-center">{children}</div>;
}
