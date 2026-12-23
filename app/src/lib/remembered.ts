// What the desktop app showed last, there from the first frame of its next start while the engine and the hub are
// asked again. Only on the person's own computer: a browser keeps none of it.
import { shell } from "~/platform";

const PREFIX = "plural.desktop.last.";

/** Null when there is none, or another version of the app wrote it: its shape may not be this one's. */
export function remembered<T>(name: string): T | null {
  if (shell().kind !== "desktop") return null;
  try {
    const kept = JSON.parse(localStorage.getItem(PREFIX + name) ?? "null") as { version: string; value: T } | null;
    return kept?.version === __PLURAL_APP_VERSION__ ? kept.value : null;
  } catch {
    return null;
  }
}

export function remember(name: string, value: unknown): void {
  if (shell().kind !== "desktop") return;
  try {
    if (value === null) localStorage.removeItem(PREFIX + name);
    else localStorage.setItem(PREFIX + name, JSON.stringify({ version: __PLURAL_APP_VERSION__, value }));
  } catch {
    // The next start waits for the answer.
  }
}
