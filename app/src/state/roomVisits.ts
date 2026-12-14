// Which rooms this person opened here, last first, and when each was last seen (ADR 0040). Kept on
// this computer: another one starts its own. "Seen" is what tells a room that finished while this
// person was away from one that finished before they ever looked.
import { useSyncExternalStore } from "react";

const RECENT = "plural.rooms.recent";
const SEEN = "plural.rooms.seen";
const SINCE = "plural.rooms.since";
const KEEP = 20;
// Rooms not looked at for this long are forgotten, so the record does not grow forever.
const FORGET_MS = 30 * 24 * 60 * 60_000;

interface Visits {
  recent: string[];
  seen: Record<string, number>;
  /** When this computer first showed each room: what keeps the "in progress" list in one order. */
  since: Record<string, number>;
}

function numbers(value: unknown): Record<string, number> {
  return value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number")) : {};
}

function read(): Visits {
  try {
    const recent: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return {
      recent: Array.isArray(recent) ? recent.filter((room): room is string => typeof room === "string").slice(0, KEEP) : [],
      seen: numbers(JSON.parse(localStorage.getItem(SEEN) ?? "{}")),
      since: numbers(JSON.parse(localStorage.getItem(SINCE) ?? "{}")),
    };
  } catch {
    return { recent: [], seen: {}, since: {} };
  }
}

let visits: Visits = read();
const listeners = new Set<() => void>();

function save(next: Visits): void {
  visits = next;
  try {
    localStorage.setItem(RECENT, JSON.stringify(next.recent));
    localStorage.setItem(SEEN, JSON.stringify(next.seen));
    localStorage.setItem(SINCE, JSON.stringify(next.since));
  } catch {
    // A full or blocked storage only forgets the visits.
  }
  listeners.forEach((listener) => listener());
}

// Rooms not seen for a while are dropped from both maps, so neither grows without end.
function pruned(seen: Record<string, number>, since: Record<string, number>, now: number) {
  const cutoff = now - FORGET_MS;
  const kept = Object.fromEntries(Object.entries(seen).filter(([, at]) => at > cutoff));
  return { seen: kept, since: Object.fromEntries(Object.entries(since).filter(([room]) => room in kept)) };
}

/** This person opened `room`: it goes first in the recent ones and counts as seen now. */
export function visit(room: string, now = Date.now()): void {
  const kept = pruned({ ...visits.seen, [room]: now }, { [room]: now, ...visits.since }, now);
  save({ ...visits, recent: [room, ...visits.recent.filter((item) => item !== room)].slice(0, KEEP), ...kept });
}

/** This person is leaving `room`: what it did meanwhile was seen; its place in the recent ones stays. */
export function seenNow(room: string, now = Date.now()): void {
  save({ ...visits, ...pruned({ ...visits.seen, [room]: now }, visits.since, now) });
}

/** Rooms shown for the first time count as seen then: what had finished before is not news. */
export function firstSight(rooms: readonly string[], now = Date.now()): void {
  const unseen = rooms.filter((room) => visits.seen[room] === undefined);
  const unknown = rooms.filter((room) => visits.since[room] === undefined);
  if (unseen.length === 0 && unknown.length === 0) return;
  save({
    ...visits,
    seen: { ...visits.seen, ...Object.fromEntries(unseen.map((room) => [room, now])) },
    since: { ...visits.since, ...Object.fromEntries(unknown.map((room) => [room, now])) },
  });
}

/** Drops a room from the recent ones, as when this person can no longer go in. */
export function forgetVisit(room: string): void {
  if (visits.recent.includes(room)) save({ ...visits, recent: visits.recent.filter((item) => item !== room) });
}

export function useVisits(): Visits {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => visits,
  );
}

export const currentVisits = (): Visits => visits;
