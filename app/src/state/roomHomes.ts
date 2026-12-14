// Which organization each shared room is listed in, learned from the hub as each organization's rooms load. Mission
// cards come from this computer and do not say their organization; this lets mission control and the rail sort what
// waits for you by organization across all of them. Kept between launches: a room does not move once listed.
import { useSyncExternalStore } from "react";

const KEY = "plural.rooms.home";
const MAX = 2000;

let homes: Record<string, string> = read();
const listeners = new Set<() => void>();

function read(): Record<string, string> {
  try {
    const found = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return found && typeof found === "object" ? found : {};
  } catch {
    return {};
  }
}

/** Notes that these rooms are listed in this organization. */
export function noteHomes(organization: string, rooms: readonly string[]): void {
  if (rooms.every((room) => homes[room] === organization)) return;
  const next = { ...homes };
  for (const room of rooms) {
    delete next[room];
    next[room] = organization;
  }
  // The oldest notes go first when there are too many.
  const keys = Object.keys(next);
  for (const room of keys.slice(0, Math.max(0, keys.length - MAX))) delete next[room];
  homes = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(homes));
  } catch {
    // Kept for this launch only.
  }
  listeners.forEach((listener) => listener());
}

export function useHomes(): Record<string, string> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => homes,
  );
}
