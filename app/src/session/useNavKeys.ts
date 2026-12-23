// Moving around from the keyboard: the sidebar's rows (`data-nav`), the rooms opened last, and the organizations.
import { useEffect, useRef } from "react";
import { DIALOGS } from "~/lib/onScreen";

export type NavCommand =
  | { to: "row"; step: 1 | -1; unread?: true }
  | { to: "organization"; step: 1 | -1 }
  | { to: "organization"; index: number }
  /** Through the rooms opened last while Ctrl is held; letting go opens the one picked (ADR 0040). */
  | { to: "recent"; step: 1 | -1 };

type Keys = Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey">;

/** `writing`: the keys are in a field with text in it, where ⇧↑ and ⇧↓ select. */
export function navCommand(event: Keys, at: { writing: boolean; desktop: boolean }): NavCommand | null {
  const mod = event.metaKey || event.ctrlKey;
  // A browser never hands Ctrl+Tab to the page: it works in the desktop app only. ⌘[ and ⌘] are lib/viewHistory.ts's.
  if (at.desktop && event.key === "Tab" && event.ctrlKey && !event.metaKey && !event.altKey) return { to: "recent", step: event.shiftKey ? -1 : 1 };
  // In a browser ⌘1–9 stay with its tabs.
  const digit = /^Digit([1-9])$/.exec(event.code);
  if (digit && at.desktop && mod && !event.altKey && !event.shiftKey) return { to: "organization", index: Number(digit[1]) - 1 };
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : null;
  if (step === null) return null;
  if (mod) return event.altKey && !event.shiftKey ? { to: "organization", step } : null;
  if (event.altKey && event.shiftKey) return { to: "row", step, unread: true };
  if (event.altKey || (event.shiftKey && !at.writing)) return { to: "row", step };
  return null;
}

function writing(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value !== "";
  if (target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLElement && target.isContentEditable) return target.textContent !== "";
  return window.getSelection()?.isCollapsed === false;
}

const wrap = (index: number, length: number) => (index + length) % length;

/** The first wanted row `step` by step from `at` (-1: no row is marked), round the end; -1 if none. */
export function nextRow(wanted: boolean[], at: number, step: 1 | -1): number {
  const start = at !== -1 ? at : step > 0 ? -1 : wanted.length;
  for (let moved = 1; moved <= wanted.length; moved++) {
    const index = wrap(start + moved * step, wanted.length);
    if (wanted[index]) return index;
  }
  return -1;
}

export function useNavKeys(options: {
  desktop: boolean;
  /** As the rail lists them; null is one's own sessions. */
  organizations: (string | null)[];
  selected: string | null;
  onOrganization: (id: string | null) => void;
  /** Shows the sidebar, so the row being picked is seen. */
  onReveal: () => void;
  /** A step through the rooms opened last; `done` when Ctrl is let go (open it) or Escape pressed (don't). */
  /** Says whether there was anything to step through: only then does letting go of Ctrl open the pick. */
  onRecent?: (step: 1 | -1) => boolean;
  onRecentDone?: (open: boolean) => void;
}): void {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    // A row is only focused while the modifier is held and opened when it is let go: opening each
    // one passed on the way would start its agent.
    let picked: { row: HTMLElement; held: "Alt" | "Shift"; from: Element | null } | null = null;
    let stepping = false;
    const down = (event: KeyboardEvent) => {
      if (stepping && event.key === "Escape") {
        event.preventDefault();
        stepping = false;
        latest.current.onRecentDone?.(false);
        return;
      }
      if (picked !== null && event.key === "Escape") {
        event.preventDefault();
        if (picked.from instanceof HTMLElement) picked.from.focus();
        picked = null;
        return;
      }
      if (event.defaultPrevented || event.isComposing || document.querySelector(DIALOGS) !== null) return;
      const now = latest.current;
      const command = navCommand(event, { writing: writing(event.target), desktop: now.desktop });
      if (command === null) return;
      if (command.to === "recent") {
        if (now.onRecent === undefined) return;
        event.preventDefault();
        if (now.onRecent(command.step)) stepping = true;
        return;
      }
      if (command.to === "organization") {
        const ids = now.organizations;
        const id = "index" in command ? ids[command.index] : ids[wrap(ids.indexOf(now.selected) + command.step, ids.length)];
        if (id === undefined || ids.length < 2) return;
        event.preventDefault();
        picked = null;
        if (id !== now.selected) now.onOrganization(id);
        return;
      }
      const rows = [...document.querySelectorAll<HTMLElement>("[data-nav]:not(:disabled)")];
      if (rows.length === 0) return;
      event.preventDefault();
      const at = picked !== null ? rows.indexOf(picked.row) : rows.findIndex((row) => row.closest("[data-active]") !== null);
      const row = rows[nextRow(rows.map((row) => !command.unread || row.hasAttribute("data-unread")), at, command.step)];
      if (row === undefined) return;
      picked = { row, held: event.altKey ? "Alt" : "Shift", from: picked !== null ? picked.from : document.activeElement };
      now.onReveal();
      // After the reveal is drawn: a hidden sidebar is inert and takes no focus.
      // A tap let go within the same frame has already opened it: focus then stays where that put it.
      requestAnimationFrame(() => {
        if (picked?.row === row) row.focus();
      });
    };
    const up = (event: KeyboardEvent) => {
      if (stepping && event.key === "Control") {
        stepping = false;
        latest.current.onRecentDone?.(true);
        return;
      }
      if (picked === null || event.key !== picked.held) return;
      const { row } = picked;
      picked = null;
      row.click();
    };
    const cancel = () => {
      picked = null;
      if (stepping) latest.current.onRecentDone?.(false);
      stepping = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", cancel);
    };
  }, []);
}
