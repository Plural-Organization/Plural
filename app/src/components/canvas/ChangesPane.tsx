// Every change of a repository, or of one commit, in one wide view: the files one under another, in one column or two, with the code
// coloured and the changed words marked. Only the rows near the screen are drawn, so a long diff scrolls like a
// short one. A file's diff is read when it comes near the screen, and again when git changed.
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon, ChevronsDownIcon, ChevronsUpIcon, Columns2Icon, FileDiffIcon, HistoryIcon, MinusIcon, Rows2Icon, TriangleAlertIcon, Undo2Icon, UserPenIcon } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { lang, t } from "~/i18n";
import { changedWords, fileLines, pairsOf, parseDiff, piecesOf, rowsOf, sidesOf, withConflicts, type Bar, type DiffLine, type Opened, type Row, type Token } from "~/lib/diff";
import { keysText } from "~/lib/shortcuts";
import { cn, isMacPlatform } from "~/lib/utils";
import { agoPhrase, reason, shell, type Blame, type ChangedFile, type CommitDetail, type Conflict, type FileDiff, type GitStatus } from "~/platform";
import type { Changes } from "~/session/useChanges";
import { DiffStats } from "../chat/DiffView";
import { baseName, Notice, StageBox, toggleStage } from "../details/ChangesTab";
import { StoryView, type StoryHost } from "./StoryView";
import { Button } from "../ui/button";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
import { Tip } from "../ui/tip";

/** Heights of what is drawn, in pixels. Every row has a known one, which is what lets the others be left out. */
export const LINE = 20;
export const BAR = 28;
const HEADER = 36;
/** How far beyond the screen rows are drawn, and the steps in which that moves. */
const BEYOND = 600;
const STEP = 200;
/** How many hidden lines one click shows. */
const MORE = 20;
/** Two columns need this much room; below it there is one, whatever was picked. */
const SPLIT_WIDTH = 720;
/** A file with more text than this keeps one colour: reading it would hold up the window. */
const MAX_COLORED = 600_000;
/** A longer line is drawn only this far. */
const MAX_LINE = 2_000;

const SPLIT_KEY = "plural.desktop.diff.split";

/** What to show: the changes on disk, or a commit of a repository, with the file to bring to the top. A new object each time one is asked for. */
export interface DiffTarget {
  repo: string;
  file: string | null;
  commit: string | null;
  /** The whole work, by chapter. */
  told?: boolean;
}

/** Tells the files when the view moved, or when anything in it changed its height. */
export interface View {
  scroller: RefObject<HTMLDivElement | null>;
  listen: (listener: () => void) => () => void;
}

/** Where each file stands: its element, its rows with their tops, and how far down them each hunk starts. */
type Places = Map<string, { element: HTMLElement; hunks: number[]; rows: Row[]; tops: number[] }>;

/** What is at the top of the view: a line of a file, and how far it is scrolled past. */
interface Spot {
  file: string;
  line: DiffLine | null;
  past: number;
}

function spotAt(places: Places, box: HTMLElement): Spot | null {
  const edge = box.getBoundingClientRect().top;
  for (const [file, { element, rows, tops }] of places) {
    const { top, bottom } = element.getBoundingClientRect();
    if (top > edge || bottom <= edge) continue;
    const y = edge - top;
    // The line under the file's name; on a hunk's bar, the one after it.
    let at = rowAt(tops, y);
    while (rows[at] !== undefined && rows[at]!.kind !== "line") at++;
    const row = rows[at];
    const line = row?.kind === "line" ? (row.cells[0] ?? row.cells[1] ?? null) : null;
    return { file, line: y === 0 ? null : line, past: y === 0 || line === null ? y : y - tops[at]! };
  }
  return null;
}

/** A commit with its files; null while there is none to show or it is being read. */
function useCommit(room: string, repo: string, sha: string | null): { commit: CommitDetail | null; problem: string | null } {
  const [held, setHeld] = useState<{ sha: string; commit: CommitDetail | null; problem: string | null } | null>(null);
  useEffect(() => {
    if (sha === null) return;
    let stale = false;
    shell()
      .gitCommitDetail(room, repo, sha)
      .then(
        (commit) => void (stale || setHeld({ sha, commit, problem: null })),
        (caught) => void (stale || setHeld({ sha, commit: null, problem: reason(caught) })),
      );
    return () => {
      stale = true;
    };
  }, [room, repo, sha]);
  return held !== null && held.sha === sha ? held : { commit: null, problem: null };
}

interface ChangesPaneProps {
  changes: Changes;
  target: DiffTarget | null;
  onOpen: (file: string | null, commit: string | null) => void;
  onHistory: (path: string) => void;
  /** What the chapters need of the session. */
  story: StoryHost;
}

export function ChangesPane({ changes, target, onOpen, onHistory, story }: ChangesPaneProps) {
  const { active, status, failure } = changes;
  // Another repository has other commits: there its changes on disk are shown.
  const sha = target !== null && target.repo === active?.path ? target.commit : null;
  const { commit, problem } = useCommit(changes.room, active?.path ?? "", sha);
  const error = changes.error ?? problem;
  const [blamed, setBlamed] = useState(false);
  const [wantSplit, setWantSplit] = useState(() => {
    try {
      return localStorage.getItem(SPLIT_KEY) !== "no";
    } catch {
      return true;
    }
  });
  const [wide, setWide] = useState(true);
  const split = wantSplit && wide;
  const [told, setTold] = useState(target?.told === true);
  // A file or a commit that is asked for is shown as such.
  useEffect(() => {
    if (target?.told === true) setTold(true);
    else if (target !== null && (target.file !== null || target.commit !== null)) setTold(false);
  }, [target]);
  const chapters = told && sha === null && active !== null;
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const listeners = useRef(new Set<() => void>());
  const places = useRef<Places>(new Map());
  const view = useMemo<View>(
    () => ({
      scroller,
      listen: (listener) => {
        listeners.current.add(listener);
        return () => listeners.current.delete(listener);
      },
    }),
    [],
  );
  const tell = useRef(() => {
    for (const listener of listeners.current) listener();
  }).current;
  // One column and two are not equally long: the line that was at the top comes back to it.
  const spot = useRef<Spot | null>(null);
  useLayoutEffect(() => {
    const box = scroller.current;
    const place = spot.current === null ? undefined : places.current.get(spot.current.file);
    if (box === null || spot.current === null || place === undefined) return;
    const { line, past } = spot.current;
    const at = line === null ? -1 : place.rows.findIndex((row) => row.kind === "line" && row.cells.some((cell) => cell !== null && (line.kind === "del" ? cell.old === line.old : cell.new === line.new)));
    box.scrollTop += place.element.getBoundingClientRect().top - box.getBoundingClientRect().top + past + (at < 0 ? 0 : place.tops[at]!);
  }, [split]);
  const files = sha !== null ? (commit?.files ?? null) : status?.repo ? status.files : null;
  const shown = !chapters && files !== null && files.length > 0;

  useLayoutEffect(() => {
    const box = scroller.current;
    const inner = content.current;
    if (box === null || inner === null) return;
    const observer = new ResizeObserver(() => {
      setWide(box.clientWidth >= SPLIT_WIDTH);
      tell();
    });
    observer.observe(box);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [shown, tell]);

  // Once per ask: a refresh must not pull the view back to the file that was picked before it.
  const reached = useRef<DiffTarget | null>(null);
  useLayoutEffect(() => {
    if (target === null || reached.current === target || !shown) return;
    reached.current = target;
    if (target.file === null) scroller.current!.scrollTop = 0;
    else places.current.get(target.file)?.element.scrollIntoView({ block: "start" });
    scroller.current?.focus({ preventScroll: true });
  }, [target, shown]);

  const step = (direction: 1 | -1) => {
    const box = scroller.current;
    if (box === null || files === null) return;
    const from = box.getBoundingClientRect().top - box.scrollTop;
    const stops = files.flatMap((file) => {
      const place = places.current.get(file.path);
      if (place === undefined) return [];
      const top = place.element.getBoundingClientRect().top - from;
      // The first hunk is reached with its file's name; the name stays on top for the others.
      return place.hunks.length === 0 ? [top] : place.hunks.map((at, index) => (index === 0 ? top : top + at));
    });
    const now = box.scrollTop;
    const next = direction === 1 ? stops.find((stop) => stop > now + 2) : stops.filter((stop) => stop < now - 2).at(-1);
    if (next !== undefined) box.scrollTop = next;
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
        event.preventDefault();
        step(event.key === "ArrowDown" ? 1 : -1);
      }}
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-xs">
        {sha === null ? null : (
          <Button size="xs" variant="ghost-muted" className="-ms-1.5" onClick={() => onOpen(null, null)}>
            <ArrowLeftIcon /> {t("Changes")}
          </Button>
        )}
        <span className="min-w-0 truncate font-medium">{active?.name}</span>
        {sha !== null ? <span className="shrink-0 font-mono text-2xs text-muted-foreground">{sha.slice(0, 7)}</span> : status?.repo && status.branch !== null ? <span className="min-w-0 shrink-[2] truncate font-mono text-2xs text-muted-foreground">{status.branch}</span> : null}
        {sha !== null || active === null ? null : (
          <div className="shrink-0 [&_[role=radio]]:flex-auto">
            <Segmented label={t("How to read the changes")} value={told ? "chapters" : "files"} options={[{ id: "files", label: t("By file") }, { id: "chapters", label: t("By chapter") }]} onChange={(id) => setTold(id === "chapters")} />
          </div>
        )}
        {shown ? <span className="shrink-0 text-muted-foreground">{files.length === 1 ? t("1 file changed") : t("{count} files changed", { count: files.length })}</span> : null}
        <span className="grow" />
        {chapters ? null : <>
        <Tip label={t("Previous change")} keys={keysText("Alt+↑", isMacPlatform())}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={t("Previous change")} disabled={!shown} onClick={() => step(-1)}>
            <ArrowUpIcon />
          </Button>
        </Tip>
        <Tip label={t("Next change")} keys={keysText("Alt+↓", isMacPlatform())}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={t("Next change")} disabled={!shown} onClick={() => step(1)}>
            <ArrowDownIcon />
          </Button>
        </Tip>
        <Tip label={t("Who wrote each line")}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={t("Who wrote each line")} aria-pressed={blamed} disabled={!shown} className={cn(blamed && "bg-accent text-foreground")} onClick={() => setBlamed(!blamed)}>
            <UserPenIcon />
          </Button>
        </Tip>
        <Tip label={!wide ? t("Two columns need a wider view") : split ? t("Show in one column") : t("Show side by side")}>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={t("Show side by side")}
            aria-pressed={split}
            aria-disabled={!wide}
            className={cn(!wide && "opacity-50")}
            onClick={() => {
              if (!wide) return;
              setWantSplit(!wantSplit);
              try {
                localStorage.setItem(SPLIT_KEY, wantSplit ? "no" : "yes");
              } catch {
                // Only remembers the choice.
              }
            }}
          >
            {split ? <Columns2Icon /> : <Rows2Icon />}
          </Button>
        </Tip>
        </>}
      </div>
      {error ?? failure ? (
        <div className="px-3 pt-3">
          <Notice text={(error ?? failure)!} onDismiss={changes.dismiss} />
        </div>
      ) : null}
      {chapters ? (
        <StoryView key={active.path} room={changes.room} repo={active.path} seen={status} host={story} />
      ) : shown && active !== null ? (
        // Text in it is picked and scrolled from the keyboard too.
        <div ref={scroller} tabIndex={0} aria-label={t("Changes")} role="region" className="min-h-0 flex-1 overflow-y-auto outline-none" onScroll={() => {
            spot.current = spotAt(places.current, scroller.current!);
            tell();
          }}>
          {/* Room below the last file, so that its changes can come to the top as well. */}
          <div ref={content} key={`${active.path} ${sha}`} className="pb-[60vh]">
            {commit === null ? null : <CommitHead commit={commit} />}
            {files.map((file) => (
              <FileChange key={file.path} changes={changes} repo={active.path} status={status!} commit={commit} file={file} split={split} blamed={blamed} view={view} places={places.current} target={target} onOpen={onOpen} onHistory={onHistory} />
            ))}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-8 pb-10 text-center">
          {files === null && error === null ? (
            <Spinner />
          ) : files === null ? null : (
            <>
              <FileDiffIcon className="mb-1 size-5 text-muted-foreground" />
              <p className="text-sm font-medium">{t("No changes")}</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function CommitHead({ commit }: { commit: CommitDetail }) {
  const body = commit.message.slice(commit.message.indexOf(commit.subject) + commit.subject.length).trim();
  return (
    <div className="border-b px-4 py-3 select-text">
      <p className="text-sm font-medium text-pretty">{commit.subject || t("No message")}</p>
      {body === "" ? null : <p className="mt-1.5 max-w-[80ch] text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">{body}</p>}
      <p className="mt-1.5 text-2xs text-muted-foreground">
        {commit.author}, <time dateTime={commit.at} title={new Date(commit.at).toLocaleString(lang())}>{agoPhrase(commit.at)}</time> <span className="ms-1 font-mono">{commit.sha}</span>
      </p>
    </div>
  );
}

/** The part of an element that is on screen or near it, from its top; null while it is far. */
export function useNear(element: RefObject<HTMLElement | null>, view: View): { from: number; to: number } | null {
  const [near, setNear] = useState<{ from: number; to: number } | null>(null);
  useLayoutEffect(() => {
    const look = () => {
      const box = view.scroller.current?.getBoundingClientRect();
      const own = element.current?.getBoundingClientRect();
      if (box === undefined || own === undefined) return;
      const from = Math.floor((box.top - own.top - BEYOND) / STEP) * STEP;
      const to = Math.ceil((box.bottom - own.top + BEYOND) / STEP) * STEP;
      setNear((current) => (to <= 0 || from >= own.height ? null : current?.from === from && current.to === to ? current : { from, to }));
    };
    look();
    return view.listen(look);
  }, [element, view]);
  return near;
}

interface FileChangeProps {
  changes: Changes;
  repo: string;
  status: GitStatus;
  /** The commit shown; null is the changes on disk, the only ones there is something to do with. */
  commit: CommitDetail | null;
  file: ChangedFile;
  split: boolean;
  blamed: boolean;
  view: View;
  places: Places;
  target: DiffTarget | null;
  onOpen: (file: string | null, commit: string | null) => void;
  onHistory: (path: string) => void;
}

/** Who wrote the lines on the old side of a file, read once it is asked for. */
function useBlame(room: string, repo: string, path: string, before: string | null, tip: string | null, wanted: boolean): { blame: Blame | null; problem: string | null } {
  const [held, setHeld] = useState<{ tip: string | null; blame: Blame | null; problem: string | null } | null>(null);
  const read = held !== null && held.tip === tip;
  useEffect(() => {
    if (!wanted || read) return;
    let stale = false;
    shell()
      .gitBlame(room, repo, path, before)
      .then(
        (blame) => void (stale || setHeld({ tip, blame, problem: null })),
        (caught) => void (stale || setHeld({ tip, blame: null, problem: reason(caught) })),
      );
    return () => {
      stale = true;
    };
  }, [room, repo, path, before, tip, wanted, read]);
  return read ? held : { blame: null, problem: null };
}

function FileChange({ changes, repo, status, commit, file, split, blamed, view, places, target, onOpen, onHistory }: FileChangeProps) {
  const { room, busy } = changes;
  const block = useRef<HTMLElement>(null);
  const near = useNear(block, view);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [folded, setFolded] = useState(false);
  const [opened, setOpened] = useState<ReadonlyMap<number, Opened>>(new Map());
  useEffect(() => {
    if (target?.file === file.path) setFolded(false);
  }, [target, file.path]);

  // Read again only when git was: while it is far from the screen it waits, showing what it had.
  const read = useRef<GitStatus | CommitDetail | null>(null);
  const source = commit ?? status;
  const conflicted = file.group === "conflict";
  const wanted = near !== null && !folded && (!file.binary || conflicted);
  useEffect(() => {
    if (!wanted || read.current === source) return;
    let stale = false;
    (commit === null ? shell().gitDiff(room, repo, file.path, file.from) : shell().gitCommitDiff(room, repo, commit.sha, file.path, file.from))
      .then(
        (next) => {
          if (stale) return;
          read.current = source;
          setError(null);
          // The same answer keeps the rows, and what was worked out from them.
          setDiff((current) => (current !== null && JSON.stringify(current) === JSON.stringify(next) ? current : next));
        },
        (caught) => {
          if (stale) return;
          read.current = source;
          setError(reason(caught));
        },
      );
    return () => {
      stale = true;
    };
  }, [wanted, source, room, repo, file.path, file.from]);

  const parsed = useMemo(() => (diff === null ? null : parseDiff(diff.text)), [diff?.text]);
  const lines = useMemo(() => (parsed === null || diff!.cut ? null : fileLines(parsed, diff!.after)), [parsed, diff?.after, diff?.cut]);
  const pairs = useMemo(() => (parsed === null ? new Map<DiffLine, DiffLine>() : pairsOf(parsed)), [parsed]);
  // A new file, and a deleted one, is one change: its two columns would be one empty half.
  const whole = file.group === "untracked" || file.group === "deleted" || (file.group === "added" && file.from === null);
  const editable = commit === null && file.group === "modified";
  const rows = useMemo(() => {
    if (parsed === null) return [];
    const found = rowsOf(parsed, lines, opened, split && !whole);
    // A bar with nothing hidden is there for its hunk's buttons, which only an edited file has.
    const kept = editable ? found : found.filter((row) => row.kind !== "bar" || row.hidden > 0);
    return withConflicts(kept, diff!.unmerged?.conflicts.map((conflict) => conflict.start) ?? []);
  }, [parsed, lines, opened, split, whole, editable, diff?.unmerged]);
  const tops = useMemo(() => {
    const all = [0];
    for (const row of rows) all.push(all.at(-1)! + (row.kind === "line" ? LINE : BAR));
    return all;
  }, [rows]);
  const colors = useColors(file.path, parsed === null ? null : parsed, lines, near !== null && !folded);

  useLayoutEffect(() => {
    const element = block.current;
    if (element === null) return;
    const hunks = folded ? [] : rows.flatMap((row, index) => ((row.kind === "bar" && row.hunk !== null) || row.kind === "conflict" ? [tops[index]!] : []));
    if (!folded && rows[0]?.kind === "line") hunks.unshift(0);
    places.set(file.path, { element, hunks, rows: folded ? [] : rows, tops });
    return () => void places.delete(file.path);
  }, [places, file.path, rows, tops, folded]);

  const open = useCallback((at: number, above: number, below: number) => {
    setOpened((current) => {
      const now = current.get(at) ?? { above: 0, below: 0 };
      return new Map(current).set(at, { above: now.above + above, below: now.below + below });
    });
  }, []);

  const fresh = file.group === "untracked" || (file.group === "added" && file.from === null);
  const { blame, problem } = useBlame(room, repo, file.from ?? file.path, commit?.sha ?? null, commit?.sha ?? (status.repo ? (status.last?.sha ?? null) : null), blamed && near !== null && !folded && !file.binary && !fresh);

  const slash = file.path.lastIndexOf("/");
  const name = baseName(file.path);
  const height = tops.at(-1)!;
  return (
    <section ref={block} aria-label={file.path} className="border-b">
      <div className="group sticky top-0 z-20 flex items-center gap-2 border-b bg-code px-2.5" style={{ height: HEADER }}>
        <button type="button" aria-expanded={!folded} aria-label={folded ? t("Show the changes of {name}", { name }) : t("Hide the changes of {name}", { name })} onClick={() => setFolded(!folded)} className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          <ChevronRightIcon className={cn("size-3.5 transition-transform duration-150 motion-reduce:transition-none", !folded && "rotate-90")} />
        </button>
        {commit !== null ? null : conflicted ? <TriangleAlertIcon className="size-3.5 shrink-0 text-destructive-foreground" aria-label={t("Conflicts")} /> : <StageBox file={file} busy={busy === file.path} disabled={busy !== null} onToggle={() => toggleStage(changes, file)} />}
        <span className={cn("min-w-0 truncate font-mono text-xs", file.group === "deleted" && "line-through decoration-foreground/30")} title={file.from ? `${file.from} → ${file.path}` : file.path}>
          {slash > 0 ? <span className="text-muted-foreground">{file.path.slice(0, slash + 1)}</span> : null}
          <span className="font-medium text-foreground">{name}</span>
        </span>
        {file.from === null ? null : <span className="min-w-0 shrink-[4] truncate font-mono text-2xs text-muted-foreground">← {file.from}</span>}
        {file.binary ? <span className="shrink-0 text-2xs text-muted-foreground">{t("binary")}</span> : <DiffStats added={file.added} removed={file.removed} />}
        {blamed && problem !== null ? <span className="min-w-0 shrink-[4] truncate text-2xs text-muted-foreground" title={problem}>{problem}</span> : null}
        <span className="grow" />
        {commit === null && fresh ? null : (
          <Button size="icon-xs" variant="ghost-muted" title={t("History of this file")} aria-label={t("History of {name}", { name })} onClick={() => onHistory(commit === null ? (file.from ?? file.path) : file.path)} className="opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
            <HistoryIcon />
          </Button>
        )}
        {commit !== null ? null : (
          <Button size="icon-xs" variant="ghost-destructive" disabled={busy !== null} title={t("Discard changes")} aria-label={t("Discard changes to {name}", { name })} onClick={() => changes.setDiscard({ file, hunk: null })} className="opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
            <Undo2Icon />
          </Button>
        )}
      </div>
      {!folded && conflicted && diff !== null && diff.unmerged?.conflicts.length === 0 ? <WholeFile changes={changes} repo={repo} file={file} sides={diff.unmerged} /> : null}
      {folded ? null : file.binary ? (
        <Message text={t("Binary file, no preview")} />
      ) : error !== null ? (
        <div className="px-3 pt-3">
          <Notice text={error} />
        </div>
      ) : parsed === null ? (
        // About as tall as the diff will be, so that the files below hardly move when it comes.
        <div className="flex justify-center pt-4 text-muted-foreground" style={{ height: (file.added + file.removed + 6) * LINE + BAR }}>
          {near === null ? null : <Spinner />}
        </div>
      ) : rows.length === 0 ? (
        <Message text={t("No line changes to show")} />
      ) : (
        <>
          <div className="relative flex bg-code" style={{ height }}>
            {near === null ? null : <Rows rows={rows} tops={tops} from={near.from - HEADER} to={near.to - HEADER} split={split && !whole} colors={colors} pairs={pairs} blame={blamed ? blame : null} onOpen={onOpen}>
              {(bar) => bar.kind === "conflict" ? (
                <ConflictBar changes={changes} repo={repo} file={file} index={bar.index} conflict={diff!.unmerged!.conflicts[bar.index]!} />
              ) : (
                <HunkBar bar={bar} canOpen={lines !== null} onOpen={open} staged={bar.hunk === null ? "none" : (diff!.staged[bar.hunk] ?? "none")}>
                  {bar.hunk !== null && editable && !(diff!.cut && bar.hunk === parsed.hunks.length - 1) ? (
                    <HunkActions changes={changes} repo={repo} file={file} hunk={parsed.hunks[bar.hunk]!} staged={diff!.staged[bar.hunk] === "all"} />
                  ) : null}
                </HunkBar>
              )}
            </Rows>}
          </div>
          {diff!.cut ? <Message text={t("This diff is too long to show whole. The rest of it is not here.")} /> : null}
        </>
      )}
    </section>
  );
}

function Message({ text }: { text: string }) {
  return <p className="px-3 py-4 text-center text-xs text-muted-foreground">{text}</p>;
}

function HunkActions({ changes, repo, file, hunk, staged }: { changes: Changes; repo: string; file: ChangedFile; hunk: string; staged: boolean }) {
  const { room, busy, act } = changes;
  return (
    <>
      <Button size="xs" variant="ghost-muted" className="h-5 px-1.5 text-2xs sm:h-5 sm:text-2xs" disabled={busy !== null} onClick={() => void act(file.path, () => (staged ? shell().gitUnstageHunk(room, repo, file.path, hunk) : shell().gitStageHunk(room, repo, file.path, hunk)))}>
        {staged ? t("Unstage") : t("Stage")}
      </Button>
      <Button size="xs" variant="ghost-destructive" className="h-5 px-1.5 text-2xs sm:h-5 sm:text-2xs" disabled={busy !== null} onClick={() => changes.setDiscard({ file, hunk })}>
        {t("Discard")}
      </Button>
    </>
  );
}

/** Chooses between the two sides of one conflict. Named as the markers name them: in a rebase "ours" is the other branch. */
function ConflictBar({ changes, repo, file, index, conflict }: { changes: Changes; repo: string; file: ChangedFile; index: number; conflict: Conflict }) {
  const { room, status, busy, act } = changes;
  const ours = conflict.ours === "HEAD" && status?.repo && status.branch !== null ? status.branch : conflict.ours;
  const take = (side: "ours" | "theirs" | "both") => void act(file.path, () => shell().gitResolveConflict(room, repo, file.path, index, conflict.text, side));
  const button = "h-5 min-w-0 px-1.5 text-2xs sm:h-5 sm:text-2xs";
  return (
    <div className="flex h-full items-center gap-1 border-y border-foreground/6 bg-[color-mix(in_srgb,var(--warning)_14%,var(--code-background))] px-2 text-2xs text-warning-foreground">
      <TriangleAlertIcon className="size-3 shrink-0" />
      <span className="me-auto shrink-0 ps-1">{t("Conflict")}</span>
      {([["ours", ours || t("this side")], ["theirs", conflict.theirs || t("the other side")]] as const).map(([side, name]) => (
        <Button key={side} size="xs" variant="ghost-muted" className={button} disabled={busy !== null} title={t("Keep {name}", { name })} onClick={() => take(side)}>
          <span className="max-w-48 truncate">{t("Keep {name}", { name })}</span>
        </Button>
      ))}
      <Button size="xs" variant="ghost-muted" className={cn(button, "shrink-0")} disabled={busy !== null} onClick={() => take("both")}>
        {t("Keep both")}
      </Button>
    </div>
  );
}

/** A conflict with no markers in the text: one side deleted the file, it is binary, or the markers were edited away. */
function WholeFile({ changes, repo, file, sides }: { changes: Changes; repo: string; file: ChangedFile; sides: { ours: boolean; theirs: boolean } }) {
  const { room, busy, act } = changes;
  const resolve = (take: "ours" | "theirs") => void act(file.path, () => shell().gitResolveFile(room, repo, file.path, take));
  const keep = () => void act(file.path, () => shell().gitStage(room, repo, [file.path]));
  const choices: [string, () => void][] =
    sides.ours !== sides.theirs
      ? [[t("Keep the file"), keep], [t("Delete the file"), () => resolve(sides.ours ? "theirs" : "ours")]]
      : file.binary && sides.ours
        ? [[t("Keep the version of HEAD"), () => resolve("ours")], [t("Keep the other version"), () => resolve("theirs")]]
        : [[t("Mark as resolved"), keep]];
  return (
    <div className="flex flex-wrap items-center gap-1 border-b bg-warning/10 px-3 py-1.5 text-xs text-warning-foreground">
      <span className="me-auto">{sides.ours !== sides.theirs ? t("One side changed this file and the other deleted it.") : file.binary && sides.ours ? t("Both sides changed this file, and it is not text.") : t("No conflict is left in the text of this file.")}</span>
      {choices.map(([label, go]) => (
        <Button key={label} size="xs" variant="ghost-muted" disabled={busy !== null} onClick={go}>
          {label}
        </Button>
      ))}
    </div>
  );
}

function HunkBar({ bar, canOpen, onOpen, staged, children }: { bar: Bar; canOpen: boolean; onOpen: (at: number, above: number, below: number) => void; staged: FileDiff["staged"][number]; children: React.ReactNode }) {
  const button = "flex size-5 shrink-0 items-center justify-center rounded-md hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";
  const few = bar.hidden <= MORE;
  const count = Math.min(bar.hidden, MORE);
  return (
    <div className={cn("flex h-full items-center gap-1 border-b border-foreground/6 bg-[color-mix(in_srgb,var(--foreground)_4%,var(--code-background))] px-2 text-2xs text-muted-foreground", bar.hunk !== 0 && "border-t")}>
      {canOpen && bar.hidden > 0 ? (
        <>
          {/* Downwards from what is above: not at the top of a file, where nothing is. */}
          {bar.hunk === 0 || (bar.hunk !== null && few) ? null : (
            <button type="button" className={button} title={t("Show {count} more lines", { count })} aria-label={t("Show {count} more lines", { count })} onClick={() => onOpen(bar.at, count, 0)}>
              <ChevronsDownIcon className="size-3.5" />
            </button>
          )}
          {bar.hunk === null ? null : (
            <button type="button" className={button} title={t("Show {count} more lines", { count })} aria-label={t("Show {count} more lines above", { count })} onClick={() => onOpen(bar.at, 0, count)}>
              <ChevronsUpIcon className="size-3.5" />
            </button>
          )}
        </>
      ) : null}
      <span className="min-w-0 truncate ps-1">
        {bar.hidden > 0 ? t("{count} hidden {count:line|lines}", { count: bar.hidden }) : null}
        {bar.text !== "" ? <span className="ms-2 font-mono text-muted-foreground/80">{bar.text}</span> : null}
      </span>
      <span className="ms-auto flex shrink-0 items-center gap-0.5 ps-2">
        {staged === "none" ? null : (
          <span className="me-1 inline-flex items-center gap-1 text-success-foreground">
            {staged === "all" ? <CheckIcon className="size-3" /> : <MinusIcon className="size-3" />} {staged === "all" ? t("Staged") : t("Partly staged")}
          </span>
        )}
        {children}
      </span>
    </div>
  );
}

interface Colors {
  old: Map<number, Token[]>;
  new: Map<number, Token[]>;
}

/** The code's colours, worked out after the plain text is on screen. The old ones stay until the new are ready. */
export function useColors(path: string, parsed: ReturnType<typeof parseDiff> | null, lines: string[] | null, wanted: boolean): Colors | null {
  const [found, setFound] = useState<{ of: unknown; colors: Colors } | null>(null);
  useEffect(() => {
    if (!wanted || parsed === null || found?.of === parsed) return;
    let stale = false;
    void import("~/lib/highlight").then(async ({ highlight, languageOf }) => {
      const language = languageOf(path);
      if (stale || language === null) return;
      const sides = sidesOf(parsed, lines);
      const color = async (side: [number, string][]) => {
        if (side.reduce((sum, [, text]) => sum + text.length, 0) > MAX_COLORED) return new Map<number, Token[]>();
        // A turn of its own, so that what is typed or scrolled meanwhile gets through.
        await new Promise((done) => setTimeout(done));
        if (stale) return new Map<number, Token[]>();
        const tokens = highlight(side.map(([, text]) => text), language);
        return new Map(side.map(([at], index) => [at, tokens[index] ?? []]));
      };
      const colors = { old: await color(sides.old), new: await color(sides.new) };
      if (!stale) setFound({ of: parsed, colors });
    });
    return () => {
      stale = true;
    };
  }, [path, parsed, lines, wanted, found]);
  return found?.colors ?? null;
}

/** The index of the row at a height. */
function rowAt(tops: number[], y: number): number {
  let low = 0;
  let high = tops.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (tops[middle]! <= y) low = middle;
    else high = middle - 1;
  }
  return low;
}

interface RowsProps {
  rows: Row[];
  tops: number[];
  from: number;
  to: number;
  split: boolean;
  colors: Colors | null;
  pairs: Map<DiffLine, DiffLine>;
  blame: Blame | null;
  onOpen: (file: string | null, commit: string | null) => void;
  /** Makes the line numbers buttons that pick a line. */
  onPick?: ((line: DiffLine) => void) | undefined;
  children: (bar: Exclude<Row, { kind: "line" }>) => React.ReactNode;
}

export function Rows({ rows, tops, from, to, split, colors, pairs, blame, onOpen, onPick, children }: RowsProps) {
  const first = rowAt(tops, from);
  const last = Math.min(rows.length - 1, rowAt(tops, to));
  const bars: React.ReactNode[] = [];
  for (let index = first; index <= last; index++) {
    const row = rows[index]!;
    if (row.kind !== "line") bars.push(<div key={row.kind === "bar" ? row.at : `conflict ${row.index}`} className="absolute inset-x-0 z-10" style={{ top: tops[index], height: BAR }}>{children(row)}</div>);
  }
  // Side by side, the two halves move sideways together.
  const halves = useRef<(HTMLDivElement | null)[]>([]);
  const follow = (side: number) => {
    const other = halves.current[1 - side];
    const own = halves.current[side];
    if (other && own && other.scrollLeft !== own.scrollLeft) other.scrollLeft = own.scrollLeft;
  };
  return (
    <>
      {blame === null ? null : <Authors blame={blame} rows={rows} tops={tops} first={first} last={last} onOpen={onOpen} />}
      {(split ? [0, 1] : [0]).map((side) => (
        <Column key={side} box={(element) => void (halves.current[side] = element)} onScroll={split ? () => follow(side) : undefined} rows={rows} tops={tops} first={first} last={last} side={split ? side : null} colors={colors} pairs={pairs} onPick={onPick} />
      ))}
      {bars}
    </>
  );
}

/** Beside the old lines, who wrote them and when: once for each run of lines from one commit. */
function Authors({ blame, rows, tops, first, last, onOpen }: { blame: Blame; rows: Row[]; tops: number[]; first: number; last: number; onOpen: RowsProps["onOpen"] }) {
  const of = (index: number) => {
    const row = rows[index];
    const line = row?.kind === "line" ? row.cells[0] : null;
    return line?.old == null ? undefined : blame.lines[line.old - 1];
  };
  const drawn: React.ReactNode[] = [];
  for (let index = first; index <= last; index++) {
    const at = of(index);
    if (at === undefined || at === of(index - 1)) continue;
    const { sha, author, at: date, subject } = blame.commits[at]!;
    drawn.push(
      <button
        key={index}
        type="button"
        title={`${subject}\n${author}, ${new Date(date).toLocaleString(lang())}\n${sha.slice(0, 7)}`}
        onClick={() => onOpen(null, sha)}
        className="absolute inset-x-0 flex items-center gap-1.5 px-2 text-2xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        style={{ top: tops[index], height: LINE }}
      >
        <span className="min-w-0 flex-1 truncate text-start">{author}</span>
        <span className="shrink-0">{agoPhrase(date)}</span>
      </button>,
    );
  }
  return <div className="relative w-44 shrink-0 overflow-hidden border-e border-foreground/8">{drawn}</div>;
}

/** How many characters wide a line is drawn. */
function widthOf(text: string): number {
  let width = 0;
  for (let at = 0; at < text.length && at < MAX_LINE; at++) {
    const code = text.charCodeAt(at);
    width += code === 9 ? 4 - (width % 4) : code >= 0x1100 ? 2 : 1;
  }
  return width;
}

interface ColumnProps {
  box: (element: HTMLDivElement | null) => void;
  onScroll: (() => void) | undefined;
  rows: Row[];
  tops: number[];
  first: number;
  last: number;
  /** 0 is the old side and 1 the new one; null is one column for both. */
  side: number | null;
  colors: Colors | null;
  pairs: Map<DiffLine, DiffLine>;
  onPick: RowsProps["onPick"];
}

function Column({ box, onScroll, rows, tops, first, last, side, colors, pairs, onPick }: ColumnProps) {
  const cell = side ?? 0;
  // As wide as the longest line of all, not of those drawn, so that it does not change while scrolling.
  const { width, digits } = useMemo(() => {
    let width = 0;
    let digits = 1;
    for (const row of rows) {
      const line = row.kind === "line" ? row.cells[cell] : null;
      if (!line) continue;
      width = Math.max(width, widthOf(line.text));
      digits = Math.max(digits, String(Math.max(line.old ?? 0, line.new ?? 0)).length);
    }
    return { width, digits };
  }, [rows, cell]);
  const gutter = `calc(${digits * (side === null ? 2 : 1)}ch + ${side === null ? 2.25 : 1.25}rem)`;
  const drawn: React.ReactNode[] = [];
  for (let index = first; index <= last; index++) {
    const row = rows[index]!;
    if (row.kind !== "line") continue;
    const line = row.cells[cell] ?? null;
    const old = line !== null && (line.kind === "del" || side === 0);
    const number = line === null ? null : old ? line.old : line.new;
    drawn.push(
      <div key={index} data-diff={line?.kind ?? "none"} className="diff-row absolute inset-x-0 flex" style={{ top: tops[index], height: LINE }}>
        <span className="diff-gutter sticky start-0 z-[1] flex shrink-0 justify-end gap-2 pe-2 text-end text-muted-foreground/70 tabular-nums select-none" style={{ width: gutter }} aria-hidden>
          {side === null ? (
            <>
              <span className="flex-1">{line?.old}</span>
              <span className="flex-1">{line?.new}</span>
            </>
          ) : (
            number
          )}
          {/* Reached with the pointer alone: a stop at every line would bury the rest. The file's own button is the keyboard's way. */}
          {onPick === undefined || line === null ? null : <button type="button" tabIndex={-1} title={t("Say something about this line")} onClick={() => onPick(line)} className="absolute inset-0 rounded-sm hover:bg-primary/15 hover:ring-1 hover:ring-primary/40 hover:ring-inset" />}
        </span>
        {line === null ? null : <Code line={line} pair={pairs.get(line)} tokens={number === null ? undefined : colors?.[old ? "old" : "new"].get(number)} />}
      </div>,
    );
  }
  return (
    <div ref={box} onScroll={onScroll} className={cn("diff-scroll min-w-0 flex-1 overflow-x-auto overflow-y-hidden", side === 1 && "border-s border-foreground/8")}>
      <div className="relative min-w-full font-mono text-xs leading-[20px] [tab-size:4]" style={{ height: tops.at(-1), width: `calc(${gutter} + ${width + 2}ch + 1.5rem)` }}>
        {drawn}
      </div>
    </div>
  );
}

const NOT_READ: Token[] = [];

const Code = memo(function Code({ line, pair, tokens = NOT_READ }: { line: DiffLine; pair: DiffLine | undefined; tokens: Token[] | undefined }) {
  const pieces = useMemo(() => {
    const full = line.text.replace(/\r$/, "");
    const text = full.length > MAX_LINE ? `${full.slice(0, MAX_LINE)}…` : full;
    const words = pair === undefined ? null : line.kind === "del" ? changedWords(line.text, pair.text)?.[0] : changedWords(pair.text, line.text)?.[1];
    return piecesOf(text, tokens, words ?? []);
  }, [line, pair, tokens]);
  return (
    <>
      <span className="diff-sign w-[2ch] shrink-0 select-none">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : null}</span>
      {/* A box of its own: tabs are counted from where it starts. */}
      <span className="whitespace-pre">
        {pieces.map((piece, index) => (
          <span key={index} data-code={piece.color ?? undefined} className={piece.changed ? "diff-word" : undefined}>
            {piece.text}
          </span>
        ))}
      </span>
    </>
  );
});
