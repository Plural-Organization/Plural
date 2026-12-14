// The two sounds of an agent: one when it waits for this person, one when it is done. Worked out from the
// mission cards, which follow every session this app hosts or joined, open or not.
import { useEffect, useRef } from "react";
import { chime, type Chime } from "~/lib/alert";
import type { Card } from "./mission";
import { preferences } from "./preferences";

/** A run this person started and watches is quiet when it ends or asks this soon: they are looking at it. */
export const QUIET_MS = 30_000;
/** One sound at most this often for each kind, so a burst of events makes one. */
export const GAP_MS = 2_000;

interface Run {
  id: string;
  mine: boolean;
  /** When this app first saw it going. */
  since: number;
}

export interface Heard {
  /** Rooms seen connected, whose waiting items and run are known. */
  ready: Set<string>;
  /** What waits for this person, as room and id. */
  waiting: Set<string>;
  runs: Map<string, Run>;
  last: Record<Chime, number>;
}

export function nothingHeard(): Heard {
  return { ready: new Set(), waiting: new Set(), runs: new Map(), last: { attention: -Infinity, done: -Infinity } };
}

const waitingIds = (card: Card): string[] => [...card.approvals, ...card.questions, ...card.joins].map((item) => `${card.room}:${item.id}`);

/** What changed since the last cards, and the sound it calls for. `watching`: the room open in a focused window. */
export function hear(memory: Heard, cards: Card[], now: number, watching: string | null): { memory: Heard; play: Chime | null } {
  const next: Heard = { ready: new Set(), waiting: new Set(), runs: new Map(), last: memory.last };
  let attention = false;
  let done = false;
  for (const card of cards) {
    // Offline or still connecting: what it holds is old, and what shows on reconnecting is not news.
    if (card.status === "offline" || card.status === "connecting") continue;
    const before = memory.runs.get(card.room);
    const run = card.run === null ? null : before?.id === card.run.id ? before : { ...card.run, since: now };
    const quiet = (about: Run | null | undefined) => watching === card.room && about?.mine === true && now - about.since < QUIET_MS;
    const ids = waitingIds(card);
    if (memory.ready.has(card.room)) {
      if (ids.some((id) => !memory.waiting.has(id)) && !quiet(run ?? before)) attention = true;
      // A run ended, or another took its place. A guest hears only the runs they started.
      if (before !== undefined && run?.id !== before.id && (card.isHost || before.mine) && !quiet(before)) done = true;
    }
    next.ready.add(card.room);
    for (const id of ids) next.waiting.add(id);
    if (run !== null) next.runs.set(card.room, run);
  }
  // Waiting outranks done: the agent that asks is the one held up.
  const play: Chime | null = attention ? "attention" : done ? "done" : null;
  if (play === null || now - memory.last[play] < GAP_MS) return { memory: next, play: null };
  return { memory: { ...next, last: { ...next.last, [play]: now } }, play };
}

/** Plays the agent's sounds for these cards, if the person keeps them on. */
export function useAgentSounds(cards: Card[], openRoom: string | null): void {
  const memory = useRef(nothingHeard());
  useEffect(() => {
    const watching = typeof document !== "undefined" && document.hasFocus() && !document.hidden ? openRoom : null;
    const heard = hear(memory.current, cards, Date.now(), watching);
    memory.current = heard.memory;
    if (heard.play !== null && preferences().sounds) chime(heard.play);
  }, [cards]);
}
