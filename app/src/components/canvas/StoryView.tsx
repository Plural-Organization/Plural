// The change told in chapters (ADR 0060): what is different now, then one idea at a time with only its own code. The
// words are the agent's and the code is git's; what no chapter speaks of has a place of its own, so nothing is missed.
import { CheckIcon, ChevronRightIcon, MessageSquareIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "~/i18n";
import { isRead, type Piece, type Story } from "~/lib/chapters";
import { pairsOf, parseDiff, rowsOf, type DiffLine, type Row } from "~/lib/diff";
import type { Draft } from "~/lib/remarks";
import { cn } from "~/lib/utils";
import { useStory, type StoryState } from "~/state/story";
import { DiffStats } from "../chat/DiffView";
import { baseName, Notice } from "../details/ChangesTab";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { BAR, LINE, Rows, useColors, useNear, type View } from "./ChangesPane";

export interface StoryHost {
  running: boolean;
  /** Asks the session's agent outside the conversation. */
  ask: (question: string) => Promise<string>;
  /** Sends a prompt to the session's agent. */
  onAsk: (text: string) => void;
}

/** One place to read: a chapter, or what stands apart from them. */
export interface Section {
  id: string;
  title: string;
  text: string;
  line: string;
  pieces: Piece[];
  /** Its number, for a chapter. */
  number: number | null;
  /** Its words are older than its code. */
  changed?: boolean;
}

export function sectionsOf({ told, story }: Pick<StoryState, "told" | "story">): Section[] {
  if (story === null) return [];
  return [
    ...told.chapters.map(({ chapter, pieces, changed }, index): Section => ({ id: `chapter ${index}`, title: chapter.title, text: chapter.text, line: chapter.line, pieces, number: index + 1, changed })),
    ...(told.untold.length === 0 ? [] : [{ id: "untold", title: t("Not in the story"), text: t("No chapter speaks of these changes: the agent left them out, or they came after."), line: "", pieces: told.untold, number: null }]),
    ...(told.quiet.length === 0 ? [] : [{ id: "quiet", title: t("Can be skimmed"), text: t("Tests, lock files and generated code."), line: "", pieces: told.quiet, number: null }]),
  ];
}

/** Where "Read, next" goes: the next one not read yet, around the end; null when all is read. What may be skimmed is not in the way. */
export function nextUnread(sections: readonly Section[], from: string | null, read: ReadonlySet<string>): string | null {
  const at = sections.findIndex((section) => section.id === from);
  const order = [...sections.slice(at + 1), ...sections.slice(0, at + 1)];
  return order.find((section) => section.id !== from && section.id !== "quiet" && !isRead(section.pieces, read))?.id ?? null;
}

const added = (pieces: readonly Piece[]) => pieces.reduce((sum, piece) => sum + piece.added, 0);
const removed = (pieces: readonly Piece[]) => pieces.reduce((sum, piece) => sum + piece.removed, 0);
const files = (pieces: readonly Piece[]) => new Set(pieces.map((piece) => piece.file.path)).size;

/** What a remark is about: a line of a file, a file (no line), or a chapter. */
export type Place = { path: string; line: DiffLine | null } | { chapter: string; paths: string[] };

/** What the agent gets with a remark: the place, the line as it is, and the person's words. */
export function placePrompt(place: Place, text: string): string {
  if ("chapter" in place) return `${place.chapter} (${place.paths.join(", ")})\n\n${text}`;
  const { path, line } = place;
  const at = line === null ? path : `${path}:${line.new ?? line.old}`;
  return `${at}${line === null ? "" : `\n> ${line.kind === "del" ? "- " : line.kind === "add" ? "+ " : ""}${line.text.trim()}`}\n\n${text}`;
}

export function StoryView({ room, repo, seen, host }: { room: string; repo: string; seen: unknown; host: StoryHost }) {
  const state = useStory(room, repo, seen, host.ask);
  return <StoryPage state={state} running={host.running} onAsk={host.onAsk} />;
}

export function StoryPage({ state, running, onAsk }: { state: StoryState; running: boolean; onAsk: (text: string) => void }) {
  const { story, pieces, busy, problem } = state;
  const [at, setAt] = useState<string | null>(null);
  const sections = useMemo(() => sectionsOf(state), [state.told, story]);
  // A chapter whose change is gone leaves the reader at the beginning.
  const open = sections.find((section) => section.id === at) ?? null;
  const chapters = sections.filter((section) => section.id !== "quiet");
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    page.current?.scrollTo({ top: 0 });
  }, [open?.id]);

  if (pieces === null || story === null || pieces.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-8 pb-10 text-center" aria-live="polite">
        {problem !== null ? <div className="max-w-md"><Notice text={problem} /></div> : null}
        {pieces === null ? (problem === null ? <Spinner /> : null) : pieces.length === 0 ? <p className="text-sm font-medium">{t("No changes")}</p> : busy ? (
          <>
            <Spinner />
            <p className="mt-1 text-sm text-muted-foreground">{t("The agent is telling the change")}</p>
          </>
        ) : (
          <>
            <p className="font-display text-lg font-semibold text-balance">{t("Read the change in chapters")}</p>
            <p className="max-w-sm text-sm text-pretty text-muted-foreground">{t("The agent sorts {count} {count:change|changes} into a few steps and says why each was made. It is one question to the model, and nothing of it goes into the chat.", { count: pieces.length })}</p>
            <Button className="mt-2" disabled={running} onClick={state.tellIt}>{t("Tell it in chapters")}</Button>
            {running ? <p className="text-xs text-muted-foreground">{t("Wait for the agent to finish")}</p> : null}
          </>
        )}
      </div>
    );
  }

  const read = chapters.filter((section) => isRead(section.pieces, state.isRead)).length;
  const again = (
    <Button size="xs" variant="ghost-muted" disabled={busy || running} title={running ? t("Wait for the agent to finish") : undefined} onClick={state.tellIt}>
      {busy ? <Spinner size="sm" /> : <RefreshCwIcon />} {t("Tell it again")}
    </Button>
  );
  const next = open === null ? null : nextUnread(sections, open.id, state.isRead);
  const done = open !== null && isRead(open.pieces, state.isRead);
  return (
    <div className="flex min-h-0 flex-1 flex-col @2xl/canvas:flex-row">
      <Contents sections={sections} open={open?.id ?? null} read={state.isRead} overview onOpen={setAt}>
        <p aria-live="polite">{t("Read: {read} of {count}", { read, count: chapters.length })}</p>
        {state.told.untold.length === 0 ? <p>{t("All of the change is here, nothing is left out.")}</p> : null}
        <span className="-ms-2">{again}</span>
      </Contents>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {problem !== null ? <div className="px-4 pt-3"><Notice text={problem} /></div> : null}
        {open === null ? (
          <div ref={page} className="min-h-0 flex-1 overflow-y-auto px-5 py-6 select-text @2xl/canvas:px-8">
            <Overview story={story} changed={state.told.changed} sections={chapters} read={state.isRead} onOpen={setAt} />
          </div>
        ) : (
          <Reading key={open.id} section={open} page={page} remarks={{ onAdd: (place, text) => onAsk(placePrompt(place, text)) }} whole>
            {done ? <Button variant="ghost" onClick={() => state.mark(open.pieces, false)}>{t("Mark as not read")}</Button> : null}
            <Button
              onClick={() => {
                if (!done) state.mark(open.pieces, true);
                setAt(next);
              }}
            >
              {done ? (next === null ? t("To the beginning") : t("Next")) : next === null ? t("Mark as read") : t("Mark as read, next")}
            </Button>
          </Reading>
        )}
      </div>
    </div>
  );
}

/** What there is to read, with what was read. */
export function Contents({ sections, open, read, fresh, overview, onOpen, children }: { sections: Section[]; open: string | null; read: ReadonlySet<string>; /** What came since this person read it. */ fresh?: ReadonlySet<string>; overview: boolean; onOpen: (id: string | null) => void; children: React.ReactNode }) {
  return (
    <nav aria-label={overview ? t("Chapters") : t("Files")} className="flex max-h-44 shrink-0 flex-col gap-0.5 overflow-y-auto border-b bg-foreground/[0.02] p-2 @2xl/canvas:max-h-none @2xl/canvas:w-64 @2xl/canvas:border-e @2xl/canvas:border-b-0">
      {overview ? (
        <button type="button" aria-current={open === null ? "page" : undefined} onClick={() => onOpen(null)} className={cn(ENTRY, "font-medium", open === null && "bg-accent")}>
          {t("What this change is about")}
        </button>
      ) : null}
      {sections.map((section) => (
        <button key={section.id} type="button" title={overview ? undefined : section.text} aria-current={open === section.id ? "page" : undefined} onClick={() => onOpen(section.id)} className={cn(ENTRY, "flex gap-2.5", open === section.id && "bg-accent", section.id === "quiet" && "text-muted-foreground")}>
          <Mark number={section.number} read={isRead(section.pieces, read)} current={open === section.id} />
          <span className="min-w-0 flex-1">
            <span className="block text-pretty wrap-anywhere">{section.title}</span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-2xs text-muted-foreground">
              {overview ? t("{count} {count:file|files}", { count: files(section.pieces) }) : null}
              <DiffStats added={added(section.pieces)} removed={removed(section.pieces)} />
              {fresh !== undefined && section.pieces.some((piece) => fresh.has(piece.key)) ? <span className="text-warning-foreground">{t("Changed since you read it")}</span> : null}
              {section.changed ? <span className="text-warning-foreground">{t("Its code has changed")}</span> : null}
            </span>
          </span>
        </button>
      ))}
      <div className="mt-auto flex flex-col items-start gap-1 px-2 pt-3 pb-1 text-xs text-pretty text-muted-foreground">{children}</div>
    </nav>
  );
}

const ENTRY = "w-full shrink-0 rounded-lg px-2 py-1.5 text-start text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

function Mark({ number, read, current }: { number: number | null; read: boolean; current: boolean }) {
  return (
    <span className={cn("mt-px flex size-5 shrink-0 items-center justify-center rounded-full text-2xs font-medium tabular-nums", read ? "bg-success/16 text-success-foreground" : number === null ? "text-muted-foreground" : current ? "bg-primary text-primary-foreground" : "ring-1 ring-foreground/20 ring-inset")}>
      {read ? <CheckIcon className="size-3" aria-label={t("Already read")} /> : (number ?? <ChevronRightIcon className="size-3.5" aria-hidden />)}
    </span>
  );
}

export function Overview({ story, changed, sections, read, onOpen }: { story: Story; /** Its words are older than the code. */ changed: boolean; sections: Section[]; read: ReadonlySet<string>; onOpen: (id: string) => void }) {
  const first = nextUnread(sections, null, read);
  return (
    <article className="max-w-2xl">
      <h2 className="font-display text-xl leading-tight font-semibold text-balance">{story.title}</h2>
      <p className="mt-2.5 text-sm leading-relaxed text-pretty whitespace-pre-wrap text-foreground/80">{story.text}</p>
      {changed ? <OldWords /> : null}
      {story.before.length === 0 ? null : (
        <div className="mt-5 flex flex-col gap-2.5">
          <Path name={t("How it was")} steps={story.before} known={null} />
          <Path name={t("How it is")} steps={story.after} known={story.before} />
        </div>
      )}
      <ol className="mt-6 border-b">
        {sections.map((section) => (
          <li key={section.id} className="border-t">
            <button type="button" onClick={() => onOpen(section.id)} className="flex w-full items-center gap-3 rounded-sm py-3 text-start outline-none hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-ring">
              <Mark number={section.number} read={isRead(section.pieces, read)} current={false} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-pretty">{section.title}</span>
                <span className="mt-0.5 block text-sm text-pretty text-muted-foreground">{section.line || section.text}</span>
              </span>
              <DiffStats added={added(section.pieces)} removed={removed(section.pieces)} />
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        {first === null ? (
          <p className="flex items-center gap-1.5 text-sm text-success-foreground"><CheckIcon className="size-4" aria-hidden /> {t("You have read all of it")}</p>
        ) : (
          <Button onClick={() => onOpen(first)}>{sections.some((section) => isRead(section.pieces, read)) ? t("Read on") : t("Read from the first chapter")}</Button>
        )}
      </div>
    </article>
  );
}

const OldWords = () => <p className="mt-2.5 max-w-2xl text-sm text-pretty text-warning-foreground">{t("The code has changed since this was written, so some of it may no longer be true.")}</p>;

/** How something goes, step by step; the steps that were not there before stand out. */
function Path({ name, steps, known }: { name: string; steps: string[]; known: string[] | null }) {
  return (
    <div className="flex items-baseline gap-2 text-sm">
      <span className="w-16 shrink-0 font-medium">{name}</span>
      <ol className="flex min-w-0 flex-wrap items-center gap-1.5">
        {steps.map((step, index) => (
          <li key={index} className="flex items-center gap-1.5">
            {index === 0 ? null : <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
            <span className={cn("rounded-md px-2 py-1", known !== null && !known.includes(step) ? "bg-primary/12 font-medium text-foreground" : "bg-foreground/[0.06] text-foreground/80")}>{step}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A remark being written: about a line of a file, a file, or the chapter (null). */
interface Remark {
  path: string | null;
  line: DiffLine | null;
}

/** Where the remarks go: to the session's agent at once, or, for a colleague's work, to a list that is sent together. */
export interface Remarks {
  onAdd: (place: Place, text: string) => void;
  drafts?: readonly Draft[];
  onRemove?: (id: string) => void;
}

export function Reading({ section, page, remarks, whole, news, children }: { section: Section; page: React.RefObject<HTMLDivElement | null>; /** Null where nothing can be said. */ remarks: Remarks | null; /** It is told, and can be spoken of as a whole; a file by itself says what it is. */ whole: boolean; /** What to say above it. */ news?: React.ReactNode; children: React.ReactNode }) {
  const [remark, setRemark] = useState<Remark | null>(null);
  const listeners = useRef(new Set<() => void>());
  const view = useMemo<View>(() => ({ scroller: page, listen: (listener) => {
    listeners.current.add(listener);
    return () => listeners.current.delete(listener);
  } }), [page]);
  const content = useRef<HTMLDivElement>(null);
  const tell = () => listeners.current.forEach((listener) => listener());
  useEffect(() => {
    const observer = new ResizeObserver(tell);
    observer.observe(page.current!);
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, [page]);
  const byFile = useMemo(() => {
    const found = new Map<string, Piece[]>();
    for (const piece of section.pieces) found.set(piece.file.path, [...(found.get(piece.file.path) ?? []), piece]);
    return [...found];
  }, [section.pieces]);
  const send = (text: string) => {
    remarks!.onAdd(remark!.path === null ? { chapter: section.title, paths: byFile.map(([path]) => path) } : { path: remark!.path, line: remark!.line }, text);
    setRemark(null);
  };
  const drafts = remarks?.drafts;
  const add = drafts === undefined ? t("Give it to the agent") : t("Add the remark");
  const about = drafts?.filter((draft) => draft.chapter === section.title) ?? [];
  const actions = (
    <>
      {remark !== null && remark.path === null ? <div className="mb-2.5"><RemarkForm label={t("About this chapter")} add={add} onSend={send} onClose={() => setRemark(null)} /></div> : null}
      <div className="flex flex-wrap items-center gap-2">
        {remarks === null || !whole ? null : <Button variant="ghost" className="-ms-2.5" onClick={() => setRemark({ path: null, line: null })}><MessageSquareIcon /> {drafts === undefined ? t("Ask about this chapter") : t("Say something about this chapter")}</Button>}
        <span className="grow" />
        {children}
      </div>
    </>
  );
  return (
    <>
      <div ref={page} tabIndex={0} role="region" aria-label={section.title} onScroll={tell} className="min-h-0 flex-1 overflow-y-auto px-5 py-6 outline-none @2xl/canvas:px-8">
        <div ref={content}>
          {news}
          {whole ? (
            <div className="mb-5">
              <h2 className="font-display text-lg leading-snug font-semibold text-balance">{section.title}</h2>
              <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-pretty whitespace-pre-wrap text-foreground/80 select-text">{section.text || section.line}</p>
              {section.changed ? <OldWords /> : null}
            </div>
          ) : null}
          <div className="flex flex-col gap-3.5">
            {byFile.map(([path, pieces]) => (
              <FilePieces key={path} pieces={pieces} view={view} onRemark={remarks === null || (drafts !== undefined && pieces[0]!.hunk === null) ? null : (line) => setRemark({ path, line })}>
                {drafts?.filter((draft) => draft.path === path && draft.chapter === null && shows(pieces, draft.line)).map((draft) => <DraftNote key={draft.id} draft={draft} onRemove={() => remarks?.onRemove?.(draft.id)} />)}
                {remark?.path === path ? <RemarkForm key={`${remark.line?.old} ${remark.line?.new}`} label={remark.line === null ? t("About this file") : t("About line {line}", { line: remark.line.new ?? remark.line.old ?? 0 })} quote={remark.line?.text.trim()} add={add} onSend={send} onClose={() => setRemark(null)} /> : null}
              </FilePieces>
            ))}
          </div>
          {drafts === undefined ? null : (
            <div className="mt-5 flex flex-col gap-2.5">
              {about.map((draft) => <DraftNote key={draft.id} draft={draft} onRemove={() => remarks?.onRemove?.(draft.id)} />)}
              <div>{actions}</div>
            </div>
          )}
        </div>
      </div>
      {drafts === undefined ? <footer className="shrink-0 border-t px-5 py-2.5 @2xl/canvas:px-8">{actions}</footer> : null}
    </>
  );
}

/** Whether a remark is shown with these hunks: another chapter may have the other hunks of its file. */
const shows = (pieces: readonly Piece[], line: DiffLine | null): boolean => line === null || pieces.some((piece) => piece.hunk !== null && parseDiff(piece.hunk).lines.some((item) => item.kind === line.kind && item.text === line.text && item.old === line.old && item.new === line.new));

/** A remark that waits to be sent with the others. */
function DraftNote({ draft, onRemove }: { draft: Draft; onRemove: () => void }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border bg-background p-2.5 text-sm">
      <MessageSquareIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        {draft.line === null ? null : <code className="block truncate font-mono text-xs text-muted-foreground">{draft.line.new ?? draft.line.old}: {draft.line.text.trim()}</code>}
        <p className="wrap-anywhere whitespace-pre-wrap select-text">{draft.text}</p>
      </div>
      <Button size="icon-xs" variant="ghost-muted" title={t("Remove the remark")} aria-label={t("Remove the remark")} onClick={onRemove}><XIcon /></Button>
    </div>
  );
}

function RemarkForm({ label, quote, add, onSend, onClose }: { label: string; /** The line it is about: in a long file it is out of sight by now. */ quote?: string | undefined; /** The button's words. */ add: string; onSend: (text: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    // With its buttons, not the field alone.
    form.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const send = () => text.trim() !== "" && onSend(text.trim());
  return (
    <div
      ref={form}
      className="scroll-my-3 rounded-lg border bg-background p-2.5"
      onKeyDown={(event) => {
        // The pane would close on it, with what was written.
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          send();
        }
      }}
    >
      <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
        <span className="flex min-w-0 gap-2">
          <span className="shrink-0">{label}</span>
          {quote ? <code className="min-w-0 truncate font-mono text-foreground">{quote}</code> : null}
        </span>
        <Textarea ref={box} rows={2} maxLength={8_000} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="mt-2 flex justify-end gap-1.5">
        <Button size="xs" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
        <Button size="xs" variant="outline" disabled={text.trim() === ""} onClick={send}>{add}</Button>
      </div>
    </div>
  );
}

/** The first bar has nothing to divide: it is there only to say where in the file it is. */
const bare = (row: Row) => row.kind === "bar" && row.hunk === 0 && row.text === "";

/** The hunks of one file that belong to a chapter. */
function FilePieces({ pieces, view, onRemark, children }: { pieces: Piece[]; view: View; onRemark: ((line: DiffLine | null) => void) | null; children: React.ReactNode }) {
  const { file } = pieces[0]!;
  const block = useRef<HTMLDivElement>(null);
  const near = useNear(block, view);
  const text = pieces.map((piece) => piece.hunk ?? "").join("");
  const parsed = useMemo(() => parseDiff(text), [text]);
  const rows = useMemo(() => rowsOf(parsed, null, new Map(), false), [parsed]);
  const pairs = useMemo(() => pairsOf(parsed), [parsed]);
  const tops = useMemo(() => {
    const all = [0];
    for (const row of rows) all.push(all.at(-1)! + (row.kind === "line" ? LINE : bare(row) ? 0 : BAR));
    return all;
  }, [rows]);
  const colors = useColors(file.path, parsed, null, near !== null);
  const slash = file.path.lastIndexOf("/");
  return (
    <section aria-label={file.path} className="overflow-hidden rounded-xl border">
      <div className="flex h-9 items-center gap-2 border-b bg-code px-3">
        <span className={cn("min-w-0 truncate font-mono text-xs", file.group === "deleted" && "line-through decoration-foreground/30")} title={file.from === null ? file.path : `${file.from} → ${file.path}`}>
          {slash > 0 ? <span className="text-muted-foreground">{file.path.slice(0, slash + 1)}</span> : null}
          <span className="font-medium">{baseName(file.path)}</span>
        </span>
        <span className="grow" />
        <DiffStats added={added(pieces)} removed={removed(pieces)} />
        {onRemark === null ? null : (
          <Button size="icon-xs" variant="ghost-muted" title={t("Say something about this file")} aria-label={t("Say something about {name}", { name: baseName(file.path) })} onClick={() => onRemark(null)}>
            <MessageSquareIcon />
          </Button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="px-3 py-4 text-center text-xs text-muted-foreground">{file.binary ? t("Binary file, no preview") : file.cut ? t("This file's change is too long to tell. Read it by file.") : file.from !== null ? t("Renamed from {name}", { name: file.from }) : t("No line changes to show")}</p>
      ) : (
        <div ref={block} className="relative flex bg-code" style={{ height: tops.at(-1) }}>
          {near === null ? null : (
            <Rows rows={rows} tops={tops} from={near.from} to={near.to} split={false} colors={colors} pairs={pairs} blame={null} onOpen={() => undefined} onPick={onRemark ?? undefined}>
              {(bar) => bare(bar) ? null : <p className={cn("flex h-full items-center truncate bg-[color-mix(in_srgb,var(--foreground)_4%,var(--code-background))] px-3 font-mono text-2xs text-muted-foreground", bar.kind === "bar" && bar.hunk !== 0 && "border-t border-foreground/6")}>{bar.kind === "bar" ? bar.text : null}</p>}
            </Rows>
          )}
        </div>
      )}
      <div className="flex flex-col gap-2.5 border-t p-2.5 empty:hidden">{children}</div>
    </section>
  );
}
