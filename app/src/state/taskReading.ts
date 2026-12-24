// A colleague's work being read (ADR 0060): the change from their pushed branch, the story they sent with it, and what
// this person has read and wrote about it. The marks and the unsent remarks stay on this computer.
import type { TaskStory, TeamTask } from "@plural/client";
import { useEffect, useMemo, useState } from "react";
import { piecesOf, tell, type Piece, type Story, type Told } from "~/lib/chapters";
import type { Draft } from "~/lib/remarks";
import { shell } from "~/platform";
import { hub } from "./hub";

const KEY = "plural.tasks.readings";
const MAX_KEPT = 30;

export interface Reading {
  /** Keys of the pieces that were looked at. */
  read: string[];
  /** The commit last read, and the keys of all it was made of. */
  head: string | null;
  known: string[];
  /** What came after this person had begun to read. */
  fresh: string[];
  drafts: Draft[];
}

const NONE: Reading = { read: [], head: null, known: [], fresh: [], drafts: [] };

/** The marks once the change is at `head`. What came since is fresh only for somebody who had read some of it. */
export function moveTo(reading: Reading, head: string, keys: readonly string[]): Reading {
  if (reading.head === head) return reading;
  const now = new Set(keys);
  const known = new Set(reading.known);
  const begun = reading.read.length > 0 || reading.drafts.length > 0;
  return {
    ...reading,
    head,
    known: [...keys],
    read: reading.read.filter((key) => now.has(key)),
    fresh: begun ? keys.filter((key) => !known.has(key) || reading.fresh.includes(key)) : [],
  };
}

function kept(): [string, Reading][] {
  try {
    const found: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(found) ? (found as [string, Reading][]) : [];
  } catch {
    return [];
  }
}

const load = (task: string): Reading => ({ ...NONE, ...kept().find(([id]) => id === task)?.[1] });

function save(task: string, reading: Reading): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...kept().filter(([id]) => id !== task), [task, reading]].slice(-MAX_KEPT)));
  } catch {
    // Only the next start would have shown it.
  }
}

/** A story as the hub takes it: a chapter names at most a hundred pieces, and the rest shows as not told. */
export const forTask = (story: Story): TaskStory => ({ ...story, chapters: story.chapters.map((chapter) => ({ ...chapter, pieces: chapter.pieces.slice(0, 100) })) }) as TaskStory;

const fromTask = (story: TaskStory): Story => ({
  title: story.title,
  text: story.text ?? "",
  before: story.before ?? [],
  after: story.after ?? [],
  chapters: story.chapters.map((chapter) => ({ title: chapter.title, line: chapter.line ?? "", text: chapter.text ?? "", pieces: chapter.pieces })),
});

export type ReadTask = (task: TeamTask, folder: string) => Promise<{ base: string; head: string }>;

export interface TaskReadingState {
  /** Null until it is fetched. */
  work: { head: string; pieces: Piece[] } | null;
  story: Story | null;
  told: Told;
  isRead: ReadonlySet<string>;
  fresh: ReadonlySet<string>;
  drafts: Draft[];
  error: unknown;
  mark: (pieces: readonly Piece[], read: boolean) => void;
  setDrafts: (drafts: Draft[]) => void;
}

/** Reads the work on `task` through the clone in `folder`; `attempt` is changed to try once more. */
export function useTaskReading(task: TeamTask, folder: string | null, attempt: number, read: ReadTask): TaskReadingState {
  const [work, setWork] = useState<TaskReadingState["work"]>(null);
  const [story, setStory] = useState<Story | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reading, setReading] = useState(() => load(task.id));
  useEffect(() => {
    if (folder === null) return;
    let stale = false;
    setError(null);
    // Without the story the work is read by file.
    const told = hub().taskStory(task.id).catch(() => null);
    void (async () => {
      const { base, head } = await read(task, folder);
      const pieces = piecesOf((await shell().gitBetween(base, head)).files);
      const sent = await told;
      if (stale) return;
      setStory(sent === null ? null : fromTask(sent));
      setWork({ head, pieces });
      const next = moveTo(load(task.id), head, pieces.map((piece) => piece.key));
      save(task.id, next);
      setReading(next);
    })().catch((failure: unknown) => void (stale || setError(failure)));
    return () => {
      stale = true;
    };
  }, [task.id, folder, attempt]);

  const change = (next: Partial<Reading>) => {
    const now = { ...reading, ...next };
    save(task.id, now);
    setReading(now);
  };
  const told = useMemo(() => tell(story, work?.pieces ?? []), [story, work]);
  const isRead = useMemo(() => new Set(reading.read), [reading.read]);
  const fresh = useMemo(() => new Set(reading.fresh.filter((key) => !isRead.has(key))), [reading.fresh, isRead]);
  return {
    work,
    story,
    told,
    isRead,
    fresh,
    drafts: reading.drafts,
    error,
    mark: (pieces, on) => {
      const keys = new Set(pieces.map((piece) => piece.key));
      change({ read: [...reading.read.filter((key) => !keys.has(key)), ...(on ? keys : [])] });
    },
    setDrafts: (drafts) => change({ drafts }),
  };
}
