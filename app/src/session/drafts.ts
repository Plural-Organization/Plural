import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

export interface Quote {
  key: number;
  text: string;
}

interface Draft {
  value: string;
  quotes: Quote[];
}

// What a person has typed in a box and not sent yet, by the place the box belongs to (a session, a chat).
// A box can be built again while it holds a draft, when its screen changes around it, and the words must
// not go with it. Only for as long as the window lives, and only the last few.
const KEPT = 40;
const drafts = new Map<string, Draft>();

const NOTHING: Draft = { value: "", quotes: [] };

export function readDraft(key: string | undefined): Draft {
  return key === undefined ? NOTHING : (drafts.get(key) ?? NOTHING);
}

export function writeDraft(key: string | undefined, draft: Draft): void {
  if (key === undefined) return;
  drafts.delete(key);
  if (draft.value === "" && draft.quotes.length === 0) return;
  drafts.set(key, draft);
  const oldest = drafts.keys().next();
  if (drafts.size > KEPT && !oldest.done) drafts.delete(oldest.value);
}

export function forgetDrafts(): void {
  drafts.clear();
}

/** The text and the quotes of a box, kept under `key`. Without a key it is plain state. While `held`, the box shows something else (a proposal being edited) and the kept draft stays as it was. */
export function useDraft(key: string | undefined, held = false): {
  value: string;
  setValue: Dispatch<SetStateAction<string>>;
  quotes: Quote[];
  setQuotes: Dispatch<SetStateAction<Quote[]>>;
} {
  const [value, setValue] = useState(() => readDraft(key).value);
  const [quotes, setQuotes] = useState(() => readDraft(key).quotes);
  // Another place, same box: it takes that place's draft, not the words of the one it came from.
  const was = useRef(key);
  if (was.current !== key) {
    was.current = key;
    const next = readDraft(key);
    setValue(next.value);
    setQuotes(next.quotes);
  }
  useEffect(() => {
    if (!held) writeDraft(key, { value, quotes });
  }, [key, value, quotes, held]);
  return { value, setValue, quotes, setQuotes };
}
