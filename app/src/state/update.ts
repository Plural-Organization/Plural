// The newer Plural for desktop, for the card in the sidebar, the dot on the settings button and the row in
// Settings. The app asks when it starts, every few hours after, and on coming back to the window when the last
// answer is old; the main process downloads what it finds. Each ask is one call to GitHub's API, which allows a
// computer 60 an hour, so it never asks more often than that. A browser or an app that cannot replace itself
// (a build run from source) hears "not supported" and shows nothing.
import { useSyncExternalStore } from "react";
import { shell, type UpdateStatus } from "~/platform";

const EVERY_MS = 4 * 60 * 60 * 1000;
const STALE_MS = 60 * 60 * 1000;

let status: UpdateStatus | null = null;
/** The version whose card was put away: it installs when the app quits, or from Settings. */
let later: string | null = null;
let lastAsked = 0;
let started = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function noteUpdate(next: UpdateStatus): void {
  status = next.supported ? next : null;
  emit();
}

export const currentUpdate = (): UpdateStatus | null => status;

export async function askForUpdate(): Promise<void> {
  lastAsked = Date.now();
  try {
    noteUpdate(await shell().updateCheck());
  } catch {
    // Offline or GitHub busy: the next ask tries again.
  }
}

function start(): void {
  if (started || shell().kind !== "desktop") return;
  started = true;
  shell().onUpdate(noteUpdate);
  void askForUpdate();
  setInterval(() => void askForUpdate(), EVERY_MS);
  window.addEventListener("focus", () => {
    if (Date.now() - lastAsked > STALE_MS) void askForUpdate();
  });
}

function subscribe(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Where the update is, null where the app cannot update itself; starts the checks the first time anything asks. */
export function useUpdate(): UpdateStatus | null {
  return useSyncExternalStore(subscribe, currentUpdate);
}

/** The downloaded version the card offers, or null when there is none or it was put off. */
export const offered = (): string | null => (status?.stage === "ready" && status.latest !== later ? status.latest : null);

export function useOffered(): string | null {
  return useSyncExternalStore(subscribe, offered);
}

export function putOff(): void {
  later = status?.latest ?? null;
  emit();
}
