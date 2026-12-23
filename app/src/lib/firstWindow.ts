// Which one window the app opens with, if any.

const ONBOARDED = "plural.desktop.onboarded";
// The version of the first run a person has seen; one seen before this version was set up earlier.
const VERSION = "2";

export type Visit = "new" | "updated" | "seen";

export function visitOf(store: Pick<Storage, "getItem"> = localStorage): Visit {
  try {
    const seen = store.getItem(ONBOARDED);
    return seen === null ? "new" : seen === VERSION ? "seen" : "updated";
  } catch {
    // A browser that keeps nothing would show it on every load.
    return "seen";
  }
}

export function markSeen(store: Pick<Storage, "setItem"> = localStorage): void {
  try {
    store.setItem(ONBOARDED, VERSION);
  } catch {
    // Only decides whether the window shows again.
  }
}

/**
 * The engine comes first: nothing runs without it. Then an invite, a link or the settings, whichever the person is
 * in (`busy`), and only after them the choice of an agent, or what is new for someone set up before.
 */
export function firstWindow({ visit, needsEngine, waiting, busy }: { visit: Visit; needsEngine: boolean; /** This computer has not answered yet. */ waiting: boolean; busy: boolean }): "engine" | "agent" | "news" | null {
  if (needsEngine) return "engine";
  if (visit === "seen" || waiting || busy) return null;
  return visit === "new" ? "agent" : "news";
}
