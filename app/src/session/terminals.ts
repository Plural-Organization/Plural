// The terminals of the sessions hosted here, as the page knows them (ADR 0043). They belong to a session, not to its
// view: a session taken off the screen, or connected anew, finds its tabs as they were. What is in them is drawn by
// components/terminal/screen.ts, which loads with the first card.
import { useEffect, useSyncExternalStore } from "react";
import { reason, shell, type TerminalEvent, type TerminalInfo, type TerminalOpened } from "~/platform";

export interface TerminalProblem {
  problem: (TerminalOpened & { ok: false })["problem"];
  detail: string;
}

export interface RoomTerminals {
  shown: boolean;
  list: TerminalInfo[];
  active: string | null;
  /** The list was asked for: an empty one is empty. */
  loaded: boolean;
  opening: boolean;
  problem: TerminalProblem | null;
}

const NONE: RoomTerminals = { shown: false, list: [], active: null, loaded: false, opening: false, problem: null };
const rooms = new Map<string, RoomTerminals>();
const listeners = new Set<() => void>();
const outputs = new Set<(event: TerminalEvent) => void>();
let heard = false;

export const stateOf = (room: string | null): RoomTerminals => (room === null ? NONE : (rooms.get(room) ?? NONE));

function change(room: string, part: Partial<RoomTerminals>): void {
  rooms.set(room, { ...stateOf(room), ...part });
  listeners.forEach((listener) => listener());
}

function without(room: string, id: string): void {
  const { list, active, shown } = stateOf(room);
  const at = list.findIndex((item) => item.id === id);
  if (at === -1) return;
  const left = list.filter((item) => item.id !== id);
  // The last one closed takes the card with it.
  change(room, { list: left, active: active === id ? ((left[at] ?? left.at(-1))?.id ?? null) : active, shown: shown && left.length > 0 });
}

function listen(): void {
  if (heard) return;
  heard = true;
  shell().onTerminal((event) => {
    if (event.type !== "data") {
      const room = [...rooms].find(([, state]) => state.list.some((item) => item.id === event.id))?.[0];
      if (room !== undefined) {
        if (event.type === "closed") without(room, event.id);
        else {
          const now = event.type === "title" ? { title: event.title, busy: event.busy } : { busy: false, exit: event.code };
          change(room, { list: stateOf(room).list.map((item) => (item.id === event.id ? { ...item, ...now } : item)) });
        }
      }
    }
    outputs.forEach((listener) => listener(event));
  });
}

/** Everything the terminals say, for what draws them. */
export function onTerminalEvent(listener: (event: TerminalEvent) => void): () => void {
  listen();
  outputs.add(listener);
  return () => void outputs.delete(listener);
}

async function load(room: string): Promise<void> {
  const list = await shell().terminals(room).catch(() => []);
  // One opened meanwhile is in the state already, and maybe not yet in the answer.
  const known = stateOf(room).list;
  const all = [...list.filter((item) => !known.some((other) => other.id === item.id)), ...known];
  change(room, { list: all, active: stateOf(room).active ?? all[0]?.id ?? null, loaded: true });
}

/** `room` is null where there is no terminal: a session joined, not hosted, and every session in a browser. */
export function useTerminals(room: string | null): RoomTerminals {
  const state = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => stateOf(room),
  );
  useEffect(() => {
    if (room === null || stateOf(room).loaded) return;
    listen();
    void load(room);
  }, [room]);
  return state;
}

export const showTerminals = (room: string, shown: boolean): void => change(room, { shown, problem: null });
export const pickTerminal = (room: string, id: string): void => change(room, { active: id, problem: null });
export const forgetProblem = (room: string): void => change(room, { problem: null });

/**
 * Opens one more and picks it, in the place of `instead` when that is given; false, with the problem in the state, when
 * it did not. `ready` gets its id before the state names it, so whoever draws it is there before anyone looks for it.
 */
export async function openTerminal(room: string, size: { cols: number; rows: number }, ready: (id: string) => void, instead: string | null = null): Promise<boolean> {
  if (stateOf(room).opening) return false;
  change(room, { opening: true, problem: null });
  let opened: TerminalOpened;
  try {
    opened = await shell().terminalOpen(room, size.cols, size.rows);
  } catch (error) {
    opened = { ok: false, problem: "failed", detail: reason(error) };
  }
  if (!opened.ok) {
    change(room, { opening: false, problem: opened });
    return false;
  }
  const { terminal } = opened;
  ready(terminal.id);
  const { list } = stateOf(room);
  const next = instead !== null && list.some((item) => item.id === instead) ? list.map((item) => (item.id === instead ? terminal : item)) : [...list, terminal];
  if (instead !== null) shell().terminalClose(instead);
  change(room, { opening: false, list: next, active: terminal.id });
  return true;
}

export function closeTerminal(room: string, id: string): void {
  shell().terminalClose(id);
  without(room, id);
  outputs.forEach((listener) => listener({ type: "closed", id }));
}
