import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

export interface Quote {
  key: number;
  text: string;
}

interface Draft {
  value: string;
  quotes: Quote[];
  /** Long text pasted into the box, kept apart as a card and sent after what is typed. */
  pastes?: Quote[];
}

// What a person has typed in a box and not sent yet, by the place the box belongs to (a session, a chat).
// A box can be built again while it holds a draft, when its screen changes around it, and the words must
// not go with it. Kept in this window's storage, so that neither a reload nor quitting the app takes them,
// and only the last few.
const KEPT = 40;
const PREFIX = "plural.draft.";
// Longer text (a pasted log) lasts as long as the window: the storage is small and has other things to hold.
const STORED_CHARS = 100_000;

const NOTHING: Draft = { value: "", quotes: [] };

function kept(): Map<string, Draft> {
  const found: [string, Draft & { at: number }][] = [];
  try {
    const names = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at)!).filter((name) => name.startsWith(PREFIX));
    for (const name of names) found.push([name.slice(PREFIX.length), JSON.parse(localStorage.getItem(name)!) as Draft & { at: number }]);
  } catch {
    // Blocked, or not what this module wrote: the boxes begin empty.
  }
  return new Map(found.sort(([, a], [, b]) => a.at - b.at).map(([key, { value, quotes, pastes }]) => [key, { value, quotes, ...(pastes ? { pastes } : {}) }]));
}

const drafts = kept();

function store(key: string, draft: Draft | null): void {
  try {
    const text = draft === null ? "" : JSON.stringify({ ...draft, at: Date.now() });
    if (text === "" || text.length > STORED_CHARS) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, text);
  } catch {
    // Full or blocked: the words last as long as the window.
  }
}

export function readDraft(key: string | undefined): Draft {
  return key === undefined ? NOTHING : (drafts.get(key) ?? NOTHING);
}

export function writeDraft(key: string | undefined, draft: Draft): void {
  if (key === undefined) return;
  const had = drafts.delete(key);
  if (draft.value === "" && draft.quotes.length === 0 && (draft.pastes ?? []).length === 0) {
    if (had) store(key, null);
    return;
  }
  drafts.set(key, draft);
  store(key, draft);
  const oldest = drafts.keys().next();
  if (drafts.size > KEPT && !oldest.done) {
    drafts.delete(oldest.value);
    store(oldest.value, null);
  }
}

export function forgetDrafts(): void {
  for (const key of drafts.keys()) store(key, null);
  drafts.clear();
}

/** The text and the quotes of a box, kept under `key`. Without a key it is plain state. While `held`, the box shows something else (a proposal being edited) and the kept draft stays as it was. */
export function useDraft(key: string | undefined, held = false): {
  value: string;
  setValue: Dispatch<SetStateAction<string>>;
  quotes: Quote[];
  setQuotes: Dispatch<SetStateAction<Quote[]>>;
  pastes: Quote[];
  setPastes: Dispatch<SetStateAction<Quote[]>>;
} {
  const [value, setValue] = useState(() => readDraft(key).value);
  const [quotes, setQuotes] = useState(() => readDraft(key).quotes);
  const [pastes, setPastes] = useState(() => readDraft(key).pastes ?? []);
  // Another place, same box: it takes that place's draft, not the words of the one it came from.
  const was = useRef(key);
  if (was.current !== key) {
    was.current = key;
    const next = readDraft(key);
    setValue(next.value);
    setQuotes(next.quotes);
    setPastes(next.pastes ?? []);
  }
  useEffect(() => {
    if (!held) writeDraft(key, { value, quotes, pastes });
  }, [key, value, quotes, pastes, held]);
  return { value, setValue, quotes, setQuotes, pastes, setPastes };
}
