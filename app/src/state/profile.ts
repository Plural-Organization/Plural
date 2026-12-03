// How this person shows up in the app: one of the orbs, or their own photo. Kept on this computer.
import { useSyncExternalStore } from "react";

export type Look = { kind: "auto" } | { kind: "orb"; index: number } | { kind: "photo"; data: string };

const KEY = "plural.desktop.profile";
let current: Look = (() => {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? "null") as Look | null) ?? { kind: "auto" };
  } catch {
    return { kind: "auto" };
  }
})();
const listeners = new Set<() => void>();

export function setLook(look: Look): void {
  current = look;
  try {
    localStorage.setItem(KEY, JSON.stringify(look));
  } catch {
    // A photo too large to keep still shows until the window closes.
  }
  listeners.forEach((listener) => listener());
}

export function useLook(): Look {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
