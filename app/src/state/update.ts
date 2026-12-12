// Whether a newer Plural for desktop is out, for the dot on the settings button. The app asks when it starts,
// every few hours after, and on coming back to the window when the last answer is old. Each ask is one call to
// GitHub's API, which allows a computer 60 an hour, so it never asks more often than that. A browser or an app
// that cannot replace itself (a build run from source) hears "not supported" and shows nothing.
import { useSyncExternalStore } from "react";
import { shell } from "~/platform";

const EVERY_MS = 4 * 60 * 60 * 1000;
const STALE_MS = 60 * 60 * 1000;

let latest: string | null = null;
let lastAsked = 0;
let started = false;
const listeners = new Set<() => void>();

/** What a check found, here or from the Updates row in Settings: the newer version, or null. */
export function noteUpdate(state: { supported: boolean; latest: string | null }): void {
  const next = state.supported ? state.latest : null;
  if (next === latest) return;
  latest = next;
  listeners.forEach((listener) => listener());
}

export function currentUpdate(): string | null {
  return latest;
}

async function ask(): Promise<void> {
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
  void ask();
  setInterval(() => void ask(), EVERY_MS);
  window.addEventListener("focus", () => {
    if (Date.now() - lastAsked > STALE_MS) void ask();
  });
}

/** The newer version when there is one; starts the checks the first time anything asks. */
export function useUpdate(): string | null {
  return useSyncExternalStore(
    (listener) => {
      start();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => latest,
  );
}
