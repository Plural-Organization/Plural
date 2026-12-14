// One room, one state, the same wherever it is shown: the sidebar, a channel's column of people and
// rooms, mission control and search (ADR 0040). A session this computer is in (a mission card) knows
// more than the hub and is believed first; the hub alone cannot say whom a room waits for.
import type { SharedRoom } from "@plural/client";
import type { Card } from "~/state/mission";

/** `waiting`: for this person. `done`: finished since this person last opened it. */
export type RoomState = "waiting" | "running" | "done" | "idle" | "offline";

export const STATE_ORDER: Record<RoomState, number> = { waiting: 0, running: 1, done: 2, idle: 3, offline: 4 };

/** A dot and a mark of its own for each state, so none is told by color alone. */
export const STATE_DOT: Record<RoomState, string> = {
  waiting: "bg-warning",
  running: "bg-success",
  done: "bg-info",
  idle: "bg-muted-foreground/50",
  offline: "bg-sidebar shadow-[inset_0_0_0_1.5px_var(--color-muted-foreground)] opacity-70",
};

export const STATE_LABEL: Record<RoomState, string> = {
  waiting: "Waiting for you",
  running: "Working",
  done: "Finished, not seen",
  idle: "Idle",
  offline: "The host is offline",
};

/** Whether a mission card holds something this person can answer. */
export function waitsForMe(card: Card | undefined): boolean {
  return card !== undefined && card.approvals.length + card.questions.length + card.joins.length > 0;
}

/** The time a room last changed, as the card or the hub tells it. */
export function changedAt(room: SharedRoom | undefined, card: Card | undefined): number {
  return Math.max(card?.lastActivity ?? 0, room ? Date.parse(room.updated_at) || 0 : 0);
}

/**
 * `seenAt`: when this person last had it open here, or when this computer first saw it; undefined
 * when neither, which never reads as finished-and-unseen.
 */
export function roomState(room: SharedRoom | undefined, card: Card | undefined, seenAt: number | undefined): RoomState {
  if (waitsForMe(card)) return "waiting";
  // A card that is not connected says nothing about the room; the hub may still know.
  const connected = card !== undefined && card.status !== "offline" && card.status !== "connecting";
  if (connected) {
    if (card.status === "running" || card.doing !== null) return "running";
  } else if (room !== undefined) {
    // The hub's "waiting" is someone else's question: the agent is held at work, not free.
    if (room.status === "running" || room.status === "waiting") return "running";
    if (room.status === "offline" || room.status === "archived") return "offline";
  } else if (card?.status !== "connecting") {
    return "offline";
  }
  if (seenAt !== undefined && changedAt(room, card) > seenAt) return "done";
  return "idle";
}

/**
 * What of "In progress" fits in `room` rows, each list in its own order. A room at work, waiting, finished or open
 * always shows; past that the quiet ones (idle, host offline) show newest first, so a room just started is never the one
 * left out. The rest is behind "N more".
 */
export function fitRooms<Row extends { id: string; state: RoomState }>(mine: Row[], others: Row[], room: number, active: string | null): [Row[], Row[]] {
  const all = [...mine, ...others];
  if (all.length <= room) return [mine, others];
  const quiet = (row: Row) => (row.state === "idle" || row.state === "offline") && row.id !== active;
  const kept = new Set(all.filter((row) => !quiet(row)).map((row) => row.id));
  // Each list is oldest first: the quiet ones are taken from the end, mine before others'.
  for (const row of [...[...mine].reverse(), ...[...others].reverse()]) {
    if (kept.size >= room) break;
    kept.add(row.id);
  }
  return [mine.filter((row) => kept.has(row.id)), others.filter((row) => kept.has(row.id))];
}
