// The keys the page hands over (app/src/state/shortcuts.ts), as Electron names them, for the menu and the
// system-wide quick prompt. They are kept in a file too: started at login, the app has no page to ask.
import { readFileSync, writeFileSync } from "node:fs";

export type Menued = "quick-prompt" | "new-session" | "join-session" | "mission";
/** An Electron accelerator for each; null for one turned off. */
export type Accelerators = Record<Menued, string | null>;

const DEFAULTS: Record<Menued, string> = { "quick-prompt": "Alt+Space", "new-session": "Mod+N", "join-session": "Mod+J", mission: "Mod+Shift+M" };
const KEYS = /^(?:(?:Mod|Ctrl|Alt|Shift)\+)*(?:[A-Z\d[\];',./\\`=-]|Space|F\d{1,2})$/;

/** What came from the page or the file, checked: anything that is not a shortcut falls back to the one the app came with. */
export function accelerators(keys: unknown): Accelerators {
  const given = (typeof keys === "object" && keys !== null ? keys : {}) as Record<string, unknown>;
  const of = (action: Menued): string | null => {
    const value = given[action];
    if (value === "") return null;
    const chosen = typeof value === "string" && KEYS.test(value) ? value : DEFAULTS[action];
    return chosen.replace("Mod", "CmdOrCtrl");
  };
  return { "quick-prompt": of("quick-prompt"), "new-session": of("new-session"), "join-session": of("join-session"), mission: of("mission") };
}

export function savedKeys(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function saveKeys(file: string, keys: unknown): void {
  try {
    writeFileSync(file, JSON.stringify(keys));
  } catch (error) {
    console.warn(`could not save the shortcuts: ${error instanceof Error ? error.message : String(error)}`);
  }
}
