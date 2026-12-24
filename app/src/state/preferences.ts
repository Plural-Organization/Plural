// How the app behaves on this computer: notifications, the sidebar, confirmations, the composer.
// Kept in this window's storage; every setting here is read somewhere and changes something.
import { useSyncExternalStore } from "react";
import { trackSetting } from "~/lib/analytics";
import { handheld } from "~/lib/device";
import type { Action } from "~/lib/shortcuts";
import { onOtherTab } from "~/lib/otherTabs";

export type NotifyWhen = "off" | "background" | "always";
export type SendKey = "enter" | "mod-enter";
export type ChatMode = "all" | "mention";

export interface Preferences {
  /** System alerts when the agent finishes, fails, or waits for an approval, and when the inbox gets something. */
  notify: NotifyWhen;
  /** A quiet chime when an agent waits for this person, another when it is done. */
  sounds: boolean;
  /** Sessions listed under each project before "Show more". */
  perProject: number;
  /** Projects start folded in the sidebar. */
  foldProjects: boolean;
  /** Ask before deleting a session for everyone. */
  confirmDelete: boolean;
  /** Which key sends a message; the other one adds a line. */
  send: SendKey;
  /** The little crew above the composer while sub-agents work. */
  crewStrip: boolean;
  /** Show the steps the agent took (tools, reads) in the timeline. */
  showTools: boolean;
  /** Who the agent answers in a new session you host: every message, or only ones tagging it. */
  chatMode: ChatMode;
  /** Holding Option alone in the message box talks; off by default since Option has other jobs. */
  holdToTalk: boolean;
  /** The agent repairs a failed check of its task's pull request without being asked, and the repair is sent (ADR 0058). */
  fixChecks: boolean;
  /** Shortcuts given other keys, or "" for one turned off; the rest have the keys they came with. */
  keys: Partial<Record<Action, string>>;
}

export const DEFAULTS: Preferences = {
  notify: "background",
  sounds: true,
  perProject: 6,
  foldProjects: false,
  confirmDelete: true,
  send: "enter",
  crewStrip: true,
  showTools: true,
  chatMode: "all",
  holdToTalk: false,
  fixChecks: true,
  keys: {},
};

const KEY = "plural.desktop.preferences";

function load(): Preferences {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Preferences>) };
  } catch {
    return DEFAULTS;
  }
}

let current = load();
const listeners = new Set<() => void>();
onOtherTab([KEY], () => {
  current = load();
  listeners.forEach((listener) => listener());
});

export function preferences(): Preferences {
  return current;
}

export function setPreferences(change: Partial<Preferences>): void {
  trackSetting(...Object.keys(change).filter((key) => change[key as keyof Preferences] !== current[key as keyof Preferences]));
  current = { ...current, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Still applies until the window closes.
  }
  listeners.forEach((listener) => listener());
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}

/** Whether the system shows alerts for this page. Browsers on Android have `Notification` and refuse to make one. */
export const canNotify = (): boolean => typeof Notification !== "undefined" && !/Android/i.test(navigator.userAgent);

/** A system notification, if the person wants one now. Clicking it brings the window forward. `silent`: the caller made its own sound. */
export function notify(title: string, body: string, onClick?: () => void, silent = false): void {
  const when = current.notify;
  if (when === "off") return;
  if (when === "background" && document.hasFocus()) return;
  if (!canNotify()) return;
  const show = () => {
    let note: Notification;
    try {
      note = new Notification(title, { body, silent });
    } catch {
      // Refused all the same: whoever asked for the alert goes on.
      return;
    }
    note.onclick = () => {
      window.focus();
      onClick?.();
    };
  };
  if (Notification.permission === "granted") show();
  else if (Notification.permission !== "denied") void Notification.requestPermission().then((answer) => answer === "granted" && show());
}

/** Whether a plain Enter sends: never on a phone or tablet, whose keyboard has no Shift+Enter. */
export const sendsOnEnter = (): boolean => preferences().send === "enter" && !handheld();
