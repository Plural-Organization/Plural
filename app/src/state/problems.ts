// What went wrong, in one place: every failure that is not about a field being filled in is
// reported here, and shown as a stack at the bottom right (components/Problems). A form keeps its
// own errors beside its fields.
import { useSyncExternalStore } from "react";

export interface Problem {
  id: number;
  text: string;
  /** Names a problem that is reported again while it lasts: it is one line, not one per try. */
  key: string | null;
  /** Stays until it is over (`resolve`) or closed, as a lost connection does. */
  sticky: boolean;
}

/** More than this, and the oldest goes: the stack is for what just happened. */
const KEPT = 4;

/** What went wrong since the app opened, for a report: also what was closed or shown elsewhere. In memory only. */
export interface PastProblem {
  at: Date;
  text: string;
  /** Where in the app it happened, when it is known: the top of the stack. */
  detail: string | null;
}
const PAST = 15;
const FRAMES = 8;
let past: PastProblem[] = [];
export const pastProblems = (): readonly PastProblem[] => past;

/** The place a failure came from, without its message. */
const placeOf = (error: unknown): string | null => {
  const frames = error instanceof Error ? (error.stack ?? "").split("\n").filter((line) => /:\d+:\d+/.test(line)) : [];
  return frames.length === 0 ? null : frames.slice(0, FRAMES).join("\n");
};

/** Keeps a problem for a report without showing it: a view that broke says so in its own place. */
export function remember(text: string, error?: unknown): void {
  // One that is reported again while it lasts is one line, at its latest time.
  past = [...past.filter((item) => item.text !== text), { at: new Date(), text, detail: placeOf(error) }].slice(-PAST);
}

let problems: Problem[] = [];
let next = 1;
// Lasting problems the person closed: told again only after they were over.
const closed = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

/** Shows a problem. The same one again (by key, or by its words) moves to the end, not twice. */
export function report(text: string, options: { key?: string; sticky?: boolean; error?: unknown } = {}): void {
  remember(text, options.error);
  const key = options.key ?? null;
  if (key !== null && closed.has(key)) return;
  const same = (problem: Problem) => (key !== null ? problem.key === key : problem.key === null && problem.text === text);
  // Kept under its id, so the stack does not play it in again; its time starts over.
  const id = problems.find(same)?.id ?? next++;
  problems = [...problems.filter((problem) => !same(problem)), { id, text, key, sticky: options.sticky ?? false }].slice(-KEPT);
  emit();
}

/** A problem named by `key` is over: the connection is back, the list loaded. */
export function resolve(key: string): void {
  closed.delete(key);
  if (!problems.some((problem) => problem.key === key)) return;
  problems = problems.filter((problem) => problem.key !== key);
  emit();
}

export function dismiss(id: number): void {
  const problem = problems.find((item) => item.id === id);
  // One that is not lasting goes by itself, which says nothing about whether it was read.
  if (problem?.sticky && problem.key !== null) closed.add(problem.key);
  problems = problems.filter((item) => item.id !== id);
  emit();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The problems shown now, oldest first. */
export const snapshot = (): Problem[] => problems;

export function useProblems(): Problem[] {
  return useSyncExternalStore(subscribe, snapshot);
}

/** What a crash says, or null for noise every page has: a layout loop the browser settles, a request
 * the app itself called off, another origin's script that tells nothing. */
export function crashText(error: unknown): string | null {
  if (error instanceof DOMException && error.name === "AbortError") return null;
  const text = (error instanceof Error ? error.message : typeof error === "string" ? error : "").trim();
  if (text === "" || text === "Script error." || text.startsWith("ResizeObserver loop")) return null;
  return text;
}

/** A failure nothing caught (a bug, a call that failed with no one waiting) is reported, not lost in the console. */
export function watchCrashes(target: Pick<Window, "addEventListener">, words: (text: string) => string): void {
  const tell = (error: unknown) => {
    const text = crashText(error);
    if (text !== null) report(words(text), { error });
  };
  target.addEventListener("error", (event) => tell(event.error ?? event.message));
  target.addEventListener("unhandledrejection", (event) => tell(event.reason));
}
