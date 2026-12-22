// The keys each shortcut has on this computer: the ones the person chose in Settings over the ones it came
// with. The desktop app's menu and its system-wide quick prompt get them from here (desktop/electron/shortcuts.ts).
import { useEffect, useRef, useSyncExternalStore } from "react";
import { ACTIONS, defaultKeys, pressed, keysText, type Action } from "~/lib/shortcuts";
import { isMacPlatform } from "~/lib/utils";
import { shell } from "~/platform";
import { preferences, setPreferences, usePreferences } from "./preferences";

/** Whether the quick prompt opens from any app: "taken" when something else has its keys, "env" when PLURAL_QUICK_SHORTCUT sets them. */
export type QuickKeys = "on" | "taken" | "env";

/** The keys of every action; "" for one turned off. */
export function shortcuts(): Record<Action, string> {
  const chosen = preferences().keys;
  return Object.fromEntries(ACTIONS.map((action) => [action, chosen[action] ?? defaultKeys(action, isMacPlatform())])) as Record<Action, string>;
}

/** `keys` null goes back to the ones it came with. */
export function setShortcut(action: Action, keys: string | null): void {
  const { [action]: _, ...rest } = preferences().keys;
  setPreferences({ keys: keys === null || keys === defaultKeys(action, isMacPlatform()) ? rest : { ...rest, [action]: keys } });
}

/** An action's keys as this computer writes them, or null when it has none; the component follows changes. */
export function useShortcutKeys(): (action: Action) => string | null {
  usePreferences();
  const current = shortcuts();
  return (action) => (current[action] === "" ? null : keysText(current[action], isMacPlatform()));
}

/** Runs what the keys pressed are for. A handler that answers false leaves them to others. */
export function useShortcuts(handlers: Partial<Record<Action, (event: KeyboardEvent) => unknown>>): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      // An editor that uses these keys has already taken them.
      if (event.defaultPrevented || event.isComposing) return;
      const keys = pressed(event, isMacPlatform());
      if (keys === null) return;
      const current = shortcuts();
      const action = ACTIONS.find((item) => current[item] === keys);
      const run = action === undefined ? undefined : latest.current[action];
      if (run !== undefined && run(event) !== false) event.preventDefault();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);
}

// While new keys are being pressed in Settings the system-wide ones are let go, so they reach the page.
let system: { recording: boolean; quick: QuickKeys } = { recording: false, quick: "on" };
const listeners = new Set<() => void>();

export function setSystemShortcuts(change: Partial<typeof system>): void {
  system = { ...system, ...change };
  listeners.forEach((listener) => listener());
}

export function useSystemShortcuts(): typeof system {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => system,
  );
}

/** Keeps the desktop app's menu and system-wide keys the same as the page's. */
export function useShortcutSync(): void {
  const { keys } = usePreferences();
  const { recording } = useSystemShortcuts();
  useEffect(() => {
    let live = true;
    void shell()
      .setShortcuts(shortcuts(), recording)
      .then((quick) => live && !recording && setSystemShortcuts({ quick }));
    return () => {
      live = false;
    };
  }, [keys, recording]);
}
