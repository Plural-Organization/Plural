// What a person was writing in a channel or topic and has not sent yet: the text, the files and a
// send still going up. It lives outside the composer, so moving to another chat and back keeps it,
// and a send started before leaving finishes, or keeps its files for another try.
import { useSyncExternalStore } from "react";
import type { Pending } from "./attachments";

export interface ChatDraft {
  text: string;
  pending: Pending[];
  busy: boolean;
  problem: string | null;
}

const EMPTY: ChatDraft = { text: "", pending: [], busy: false, problem: null };
const drafts = new Map<string, ChatDraft>();
const listeners = new Set<() => void>();

export const draftOf = (thread: string): ChatDraft => drafts.get(thread) ?? EMPTY;

export function changeDraft(thread: string, change: (draft: ChatDraft) => ChatDraft): void {
  const next = change(draftOf(thread));
  if (next.text === "" && next.pending.length === 0 && !next.busy && next.problem === null) drafts.delete(thread);
  else drafts.set(thread, next);
  listeners.forEach((listener) => listener());
}

/** The hub is back: what failed without it may be tried again, so no chat goes on saying that it failed. */
export function forgetProblems(): void {
  for (const [thread, draft] of [...drafts]) if (draft.problem !== null) changeDraft(thread, (now) => ({ ...now, problem: null }));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useChatDraft(thread: string): ChatDraft {
  return useSyncExternalStore(subscribe, () => draftOf(thread));
}

/**
 * Sends what the thread holds through `send`. The draft keeps the text and files until it is through,
 * so leaving the chat on the way loses nothing; a failed send keeps them, and `extra` (a voice
 * message sent at once) with them, to try again.
 */
export async function sendDraft(thread: string, body: string, files: Pending[], extra: Pending[], send: () => Promise<void>, why: (error: unknown) => string): Promise<boolean> {
  changeDraft(thread, (draft) => ({ ...draft, busy: true, problem: null }));
  try {
    await send();
  } catch (error) {
    changeDraft(thread, (draft) => ({ ...draft, busy: false, problem: why(error), pending: [...draft.pending, ...extra.filter((item) => !draft.pending.some((kept) => kept.key === item.key))] }));
    return false;
  }
  const sent = new Set(files.map((item) => item.key));
  for (const item of files) if (item.preview) URL.revokeObjectURL(item.preview);
  // Text typed while it went up stays.
  changeDraft(thread, (draft) => ({ ...draft, busy: false, text: draft.text.trim() === body ? "" : draft.text, pending: draft.pending.filter((item) => !sent.has(item.key)) }));
  return true;
}
