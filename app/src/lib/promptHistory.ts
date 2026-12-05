// The messages this person sent, kept here across sessions and reloads. What is kept and how the arrows walk
// through it is decided in @plural/client, the same as in the terminal.
import { leave, MAX_HISTORY, newer, NOT_BROWSING, older, type Browsing, type Step } from "@plural/client";

const KEY = "plural.history";

export function loadHistory(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string" && entry !== "").slice(0, MAX_HISTORY) : [];
  } catch {
    return [];
  }
}

export function saveHistory(entries: string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    // Without storage the history lasts until the page is closed.
  }
}

/** What a key does with the box, or null when the key is not for the history. `start` and `end` are the selection. */
export function recall(entries: string[], browsing: Browsing, key: string, value: string, start: number, end: number): Step | null {
  // An edit, a spoken word or a quote ends the walk: the box no longer holds the message that was picked.
  const at = entries[browsing.position] === value ? browsing : NOT_BROWSING;
  let step: Step | null = null;
  if (key === "Escape") step = leave(at);
  // Inside a long message the arrows move the cursor; only from the first or last line do they walk.
  else if (start !== end) return null;
  else if (key === "ArrowUp" && !value.slice(0, start).includes("\n")) step = older(entries, at, value);
  else if (key === "ArrowDown" && !value.slice(end).includes("\n")) step = newer(entries, at);
  return step === null || step.value === null ? null : step;
}
