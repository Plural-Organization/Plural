// The stories of this computer's sessions (ADR 0060): what the agent told, what the person has read, and a question
// under way. Kept outside the view, so an answer lands also when another view is open by then.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { lang, LANGUAGES, t } from "~/i18n";
import { isOld, isQuiet, piecesOf, readStory, storyPrompt, tell, type Piece, type Story, type Told } from "~/lib/chapters";
import { daemon, reason, shell } from "~/platform";
import { hub } from "./hub";
import { askIn } from "./inboxRun";
import { linkOf } from "./mission";
import { forTask } from "./taskReading";

const KEY = "plural.desktop.stories";
/** The oldest go first: each is a few kilobytes. */
const MAX_KEPT = 30;

interface Kept {
  story: Story | null;
  /** Keys of the pieces it was told from. */
  known: string[];
  /** Keys of the pieces that were looked at. */
  read: string[];
}

interface Entry extends Kept {
  busy: boolean;
  problem: string | null;
}

const NONE: Entry = { story: null, known: [], read: [], busy: false, problem: null };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let loaded = false;

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    for (const [name, kept] of JSON.parse(localStorage.getItem(KEY) ?? "[]") as [string, Kept][]) entries.set(name, { ...NONE, ...kept });
  } catch {
    // It can be told again.
  }
}

const nameOf = (room: string, repo: string): string => `${room}/${repo}`;

function entry(name: string): Entry {
  load();
  return entries.get(name) ?? NONE;
}

function change(name: string, next: Partial<Entry>): void {
  const now = { ...entry(name), ...next };
  // Last changed, last in the map.
  entries.delete(name);
  entries.set(name, now);
  listeners.forEach((listener) => listener());
  try {
    const kept = [...entries].filter(([, item]) => item.story !== null || item.read.length > 0).slice(-MAX_KEPT);
    localStorage.setItem(KEY, JSON.stringify(kept.map(([key, { story, known, read }]) => [key, { story, known, read }])));
  } catch {
    // Only the next start would have shown it.
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The story of a session's folder, if it was told; for the text of a pull request. */
export const storyOf = (room: string): Story | null => entry(nameOf(room, "")).story;

/** What a story is of: all but what may be skimmed, unless there is nothing else. */
export function toTell(pieces: readonly Piece[]): { loud: Piece[]; quiet: Piece[] } {
  const loud = pieces.filter((piece) => !isQuiet(piece.file.path));
  return loud.length === 0 ? { loud: [...pieces], quiet: [] } : { loud, quiet: pieces.filter((piece) => isQuiet(piece.file.path)) };
}

/** What the session's branch was cut from. Without a worktree, or with an engine that does not say, what is not committed is the change. */
const baseOf = (room: string): Promise<string | null> => daemon().worktree(room).then((found) => (found.unknown ? null : (found.base_ref ?? null)), () => null);

/** Has the change told and keeps the story; null when there is none, and the entry says why. */
async function tellFrom(name: string, pieces: readonly Piece[], ask: (question: string) => Promise<string>): Promise<Story | null> {
  if (pieces.length === 0 || entry(name).busy) return null;
  const { loud, quiet } = toTell(pieces);
  change(name, { busy: true, problem: null });
  try {
    const story = readStory(await ask(storyPrompt(loud, quiet, LANGUAGES.find((item) => item.value === lang())?.label ?? "English")), loud);
    change(name, story === null ? { problem: t("The agent answered with something else than chapters. Try once more.") } : { story, known: loud.map((piece) => piece.key) });
    return story;
  } catch (error) {
    change(name, { problem: t(reason(error)) });
    return null;
  } finally {
    change(name, { busy: false });
  }
}

/** The session's story, told again first if the code has changed since. Null when it was never told, or could not be told again. */
export async function storyNow(room: string): Promise<Story | null> {
  const name = nameOf(room, "");
  const { story, known } = entry(name);
  if (story === null) return null;
  const pieces = piecesOf((await shell().gitWork(room, "", await baseOf(room))).files);
  if (!isOld(known, toTell(pieces).loud)) return story;
  const link = linkOf(room);
  return link === null ? null : tellFrom(name, pieces, (question) => askIn(link, "story", question));
}

/** Gives the story to whoever looks at the task, once the work was pushed. The one there is goes at once, with what changed marked as such; if it is an old one, the new one follows when the agent has told it. */
export async function shareStory(room: string, task: string): Promise<void> {
  const story = storyOf(room);
  if (story === null) return;
  // Without it the work is read by file.
  const share = (told: Story) => hub().tellTask(task, forTask(told)).then(() => undefined, () => undefined);
  await share(story);
  void storyNow(room).then((now) => (now === null || now === story ? undefined : share(now)), () => undefined);
}

export interface StoryState extends Entry {
  /** Null until the change is read. */
  pieces: Piece[] | null;
  told: Told;
  isRead: ReadonlySet<string>;
  tellIt: () => void;
  mark: (pieces: readonly Piece[], read: boolean) => void;
}

/** `seen` is a new object whenever git was read again. */
export function useStory(room: string, repo: string, seen: unknown, ask: (question: string) => Promise<string>): StoryState {
  const name = nameOf(room, repo);
  const held = useSyncExternalStore(subscribe, () => entry(name));
  // Undefined until the engine has said what the session's branch was cut from; null when it was not.
  const [base, setBase] = useState<string | null | undefined>(repo === "" ? undefined : null);
  const [pieces, setPieces] = useState<Piece[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (repo !== "") return;
    let stale = false;
    void baseOf(room).then((found) => void (stale || setBase(found)));
    return () => {
      stale = true;
    };
  }, [room, repo]);
  useEffect(() => {
    if (base === undefined) return;
    let stale = false;
    shell().gitWork(room, repo, base).then(
      (work) => {
        if (stale) return;
        setPieces(piecesOf(work.files));
        setFailure(null);
      },
      (error) => void (stale || setFailure(reason(error))),
    );
    return () => {
      stale = true;
    };
  }, [room, repo, base, seen]);

  const told = useMemo(() => tell(held.story, pieces ?? []), [held.story, pieces]);
  const isRead = useMemo(() => new Set(held.read), [held.read]);
  const mark = (some: readonly Piece[], read: boolean) => {
    const keys = new Set(some.map((piece) => piece.key));
    // What is not in the change any more is forgotten with it.
    const now = new Set((pieces ?? []).map((piece) => piece.key));
    change(name, { read: [...held.read.filter((key) => now.has(key) && !keys.has(key)), ...(read ? keys : [])] });
  };
  return { ...held, problem: held.problem ?? failure, pieces, told, isRead, tellIt: () => void (pieces !== null && tellFrom(name, pieces, ask)), mark };
}
