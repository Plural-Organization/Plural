// The order of a channel's sessions: what waits for this person, then what is at work, then what is
// free. The ones out of reach are kept apart, to be folded away.
import type { SharedRoom } from "@plural/client";

export function orderRooms(rooms: SharedRoom[], { needsMe, away, keep }: { needsMe: (room: SharedRoom) => boolean; away: (room: SharedRoom) => boolean; keep: string | null }): { shown: SharedRoom[]; offline: SharedRoom[] } {
  const rank = (room: SharedRoom) => (needsMe(room) ? 0 : away(room) ? 3 : room.status === "running" || room.status === "waiting" ? 1 : 2);
  const sorted = [...rooms].sort((a, b) => rank(a) - rank(b));
  // The session on screen is never folded away.
  const folded = (room: SharedRoom) => rank(room) === 3 && room.id !== keep;
  return { shown: sorted.filter((room) => !folded(room)), offline: sorted.filter(folded) };
}
