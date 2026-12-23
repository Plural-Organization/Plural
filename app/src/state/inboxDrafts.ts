// Replies the person's own agent drafted for an item (ADR 0026), kept until the item is answered or a week passes.
import { useSyncExternalStore } from "react";
import { onOtherTab } from "~/lib/otherTabs";

const KEY = "plural.desktop.inbox.drafts";
const KEPT_MS = 7 * 24 * 3_600_000;

type Drafts = Record<string, { text: string; at: number }>;

function load(now: number): Drafts {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Drafts;
    return Object.fromEntries(Object.entries(all).filter(([, draft]) => now - draft.at < KEPT_MS));
  } catch {
    return {};
  }
}

let drafts = load(Date.now());
const listeners = new Set<() => void>();
onOtherTab([KEY], () => {
  drafts = load(Date.now());
  listeners.forEach((listener) => listener());
});

function save(next: Drafts): void {
  drafts = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Still shown until the window closes.
  }
  listeners.forEach((listener) => listener());
}

export const keepDraft = (item: string, text: string): void => save({ ...drafts, [item]: { text, at: Date.now() } });

export function dropDraft(item: string): void {
  if (item in drafts) save(Object.fromEntries(Object.entries(drafts).filter(([id]) => id !== item)));
}

export function useDraft(item: string): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => drafts[item]?.text ?? null,
  );
}
