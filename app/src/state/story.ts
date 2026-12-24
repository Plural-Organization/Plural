// The stories of this computer's sessions (ADR 0060): what the agent told, what the person has read, and a question
// under way. Kept outside the view, so an answer lands also when another view is open by then.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { lang, LANGUAGES, t } from "~/i18n";
import { isQuiet, piecesOf, readStory, storyPrompt, tell, type Piece, type Story, type Told } from "~/lib/chapters";
import { daemon, reason, shell } from "~/platform";

const KEY = "plural.desktop.stories";
/** The oldest go first: each is a few kilobytes. */
const MAX_KEPT = 30;

interface Kept {
  story: Story | null;
  /** Keys of the pieces that were looked at. */
  read: string[];
}

interface Entry extends Kept {
  busy: boolean;
  problem: string | null;
}

const NONE: Entry = { story: null, read: [], busy: false, problem: null };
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
    localStorage.setItem(KEY, JSON.stringify(kept.map(([key, { story, read }]) => [key, { story, read }])));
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
    // Without a worktree, or with an engine that does not say, what is not committed is the change.
    daemon().worktree(room).then((found) => void (stale || setBase(found.unknown ? null : (found.base_ref ?? null))), () => void (stale || setBase(null)));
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
  const tellIt = async () => {
    if (pieces === null || pieces.length === 0 || entry(name).busy) return;
    const { loud, quiet } = toTell(pieces);
    change(name, { busy: true, problem: null });
    try {
      const story = readStory(await ask(storyPrompt(loud, quiet, LANGUAGES.find((item) => item.value === lang())?.label ?? "English")), loud);
      change(name, story === null ? { problem: t("The agent answered with something else than chapters. Try once more.") } : { story });
    } catch (error) {
      change(name, { problem: t(reason(error)) });
    } finally {
      change(name, { busy: false });
    }
  };
  const mark = (some: readonly Piece[], read: boolean) => {
    const keys = new Set(some.map((piece) => piece.key));
    // What is not in the change any more is forgotten with it.
    const now = new Set((pieces ?? []).map((piece) => piece.key));
    change(name, { read: [...held.read.filter((key) => now.has(key) && !keys.has(key)), ...(read ? keys : [])] });
  };
  return { ...held, problem: held.problem ?? failure, pieces, told, isRead, tellIt: () => void tellIt(), mark };
}
