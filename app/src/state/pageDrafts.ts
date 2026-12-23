// What a person wrote in a page of the context and the hub does not have yet. Kept outside the page, so closing it
// loses nothing, and in this window's storage, so that neither does a reload or quitting the app.
import type { ContextChange, ContextEntry } from "@plural/client";
import { useSyncExternalStore } from "react";

export type PageText = Pick<ContextChange, "title" | "body" | "icon">;

export interface PageDraft {
  /** Only the fields this person changed. */
  mine: PageText;
  /** The same fields as the hub had them when this person began. */
  was: PageText;
  at: number;
  saving: boolean;
  /** Why the last save failed. */
  problem: unknown;
}

const PREFIX = "plural.page.";
// A page may be deleted meanwhile, and its text would stay for ever.
const KEPT_MS = 30 * 24 * 3_600_000;
const FIELDS = ["title", "body", "icon"] as const;

const only = (from: PageText, fields: readonly (keyof PageText)[]): PageText => Object.fromEntries(fields.map((field) => [field, from[field] ?? (field === "icon" ? null : "")]));
const changed = (text: PageText) => FIELDS.filter((field) => field in text);

function kept(): Map<string, PageDraft> {
  const found = new Map<string, PageDraft>();
  try {
    const names = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at)!).filter((name) => name.startsWith(PREFIX));
    for (const name of names) {
      const { mine, was, at } = JSON.parse(localStorage.getItem(name)!) as PageDraft;
      if (Date.now() - at < KEPT_MS) found.set(name.slice(PREFIX.length), { mine, was, at, saving: false, problem: null });
      else localStorage.removeItem(name);
    }
  } catch {
    // Blocked, or not what this module wrote: the page shows what the hub has.
  }
  return found;
}

const drafts = kept();
const listeners = new Set<() => void>();

function put(key: string, draft: PageDraft | null): void {
  if (draft === null) drafts.delete(key);
  else drafts.set(key, draft);
  try {
    if (draft === null) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, JSON.stringify({ mine: draft.mine, was: draft.was, at: draft.at }));
  } catch {
    // Full or blocked: the text lasts as long as the window.
  }
  listeners.forEach((listener) => listener());
}

export const pageKey = (organization: string, page: string): string => `${organization}.${page}`;
export const pageDraft = (key: string): PageDraft | null => drafts.get(key) ?? null;
export const dropPage = (key: string): void => put(key, null);

export function usePageDraft(key: string): PageDraft | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pageDraft(key),
  );
}

export function writePage(key: string, entry: ContextEntry, text: PageText): void {
  const before = pageDraft(key);
  const mine = { ...before?.mine, ...text };
  const was = { ...only(entry, changed(mine)), ...before?.was };
  // Typed back to what the hub has: nothing to send, unless something else is on its way there.
  if (!before?.saving && changed(mine).every((field) => mine[field] === (entry[field] ?? null))) return dropPage(key);
  put(key, { mine, was, at: Date.now(), saving: before?.saving ?? false, problem: null });
}

/** Somebody else changed on the hub what this person was changing: neither text is written over the other unasked. */
export function changedMeanwhile({ mine, was }: PageDraft, entry: ContextEntry): boolean {
  return changed(mine).some((field) => (entry[field] ?? null) !== was[field] && (entry[field] ?? null) !== mine[field]);
}

/** Sends it to the hub. `over` also replaces what somebody else wrote meanwhile. `onSaved` gets the page as the hub
 * now has it, before the draft goes. */
export async function savePage(key: string, entry: ContextEntry, send: (page: string, change: ContextChange) => Promise<ContextEntry>, onSaved: (entry: ContextEntry) => void, over = false): Promise<void> {
  const draft = pageDraft(key);
  if (draft === null || draft.saving || (!over && changedMeanwhile(draft, entry))) return;
  const { mine: sent } = draft;
  put(key, { ...draft, saving: true });
  try {
    const saved = await send(entry.id, sent);
    onSaved(saved);
    const now = pageDraft(key);
    if (now === null) return;
    // What was typed while it was on its way stays, unsent.
    const left = changed(now.mine).filter((field) => now.mine[field] !== sent[field]);
    put(key, left.length === 0 ? null : { mine: only(now.mine, left), was: only(saved, left), at: now.at, saving: false, problem: null });
  } catch (problem) {
    const now = pageDraft(key);
    if (now !== null) put(key, { ...now, saving: false, problem });
  }
}
