// Sessions this person joined on someone else's computer. Each keeps the link it came in with; the
// pass the host hands back on welcome lives in lib/saved, so a rejoin is the same person again.
import { useSyncExternalStore } from "react";
import type { JoinLink } from "@plural/client";
import { onOtherTab } from "~/lib/otherTabs";
import { forgetRoom, knownKey, linkOf, ROOM_LIMIT, savedRooms, trustKey } from "~/lib/saved";

export interface Joined {
  room: string;
  /** The link as pasted, already read. */
  link: JoinLink;
  /** The host's name once the room said it, and what to call the session in the sidebar. */
  host: string | null;
  /** The name this person goes by in that room. */
  name: string;
  joinedAt: number;
  seenAt: number;
  /** The hub channel it was opened from: without a token, the way in is a pass for this channel (ADR 0025). */
  channel?: string;
  /** What the hub lists the room as. */
  title?: string;
  /** The link was opened and has not let this person in yet: it goes before the pass of an earlier visit. */
  untried?: boolean;
}

const KEY = "plural.desktop.joined";

function load(): Joined[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is Joined => typeof item?.room === "string" && typeof item?.link?.url === "string").map((item) => ({ ...item, link: { ...item.link, key: item.link.key ?? null }, name: typeof item.name === "string" ? item.name : "" })) : [];
  } catch {
    return [];
  }
}

let current = load();
const listeners = new Set<() => void>();
onOtherTab([KEY], () => {
  current = load();
  listeners.forEach((listener) => listener());
});

function save(next: Joined[]): void {
  current = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Still listed until the window closes.
  }
  listeners.forEach((listener) => listener());
}

export function joined(): Joined[] {
  return current;
}

export function addJoined(link: JoinLink, name: string, channel?: string, title?: string): Joined {
  const now = Date.now();
  const before = current.find((item) => item.room === link.room);
  // Rejoining with the same pass keeps the link that works; a fresh invite, or a new address
  // (a room opened to the relay, or one whose host moved), replaces it.
  const pass = Boolean(link.invite || link.token || link.join);
  const keep = before !== undefined && before.link.url === link.url && !pass;
  // The hub's word for the key is taken only where none is known; a link from the host itself replaces it.
  // A link without a key never clears the one the room is known by.
  const known = knownKey(link.room) ?? before?.link.key ?? null;
  const key = link.key !== null && (pass || known === null) ? link.key : known;
  if (pass && link.key !== null) trustKey(link.room, link.key);
  const entry: Joined = { room: link.room, link: { ...(keep ? before.link : link), key }, host: before?.host ?? null, name, joinedAt: before?.joinedAt ?? now, seenAt: now, untried: pass };
  // A link with a pass of its own is a way in by itself; the channel remembered for the room does not ride along.
  const from = channel ?? (link.invite || link.token || link.join ? undefined : before?.channel);
  if (from !== undefined) entry.channel = from;
  const called = title ?? before?.title;
  if (called !== undefined) entry.title = called;
  save([entry, ...current.filter((item) => item.room !== link.room)].slice(0, ROOM_LIMIT));
  return entry;
}

export function updateJoined(room: string, change: Partial<Pick<Joined, "host" | "seenAt">>): void {
  const found = current.find((item) => item.room === room);
  if (found === undefined || Object.entries(change).every(([key, value]) => found[key as keyof Joined] === value)) return;
  save(current.map((item) => (item.room === room ? { ...item, ...change } : item)));
}

/** The room let this person in: from now on the pass from its welcome is their way back. */
export function entered(room: string): void {
  if (current.some((item) => item.room === room && item.untried)) save(current.map((item) => (item.room === room ? { ...item, untried: false } : item)));
}

/** The person compared the code with the host: the room is known by this key from now on. */
export function trustHost(room: string, key: string): void {
  // The pass was signed with the other key, so this computer would not take it: the link or the hub lets them in again.
  forgetRoom(room);
  trustKey(room, key);
  save(current.map((item) => (item.room === room ? { ...item, link: { ...item.link, key } } : item)));
}

export function leaveJoined(room: string): void {
  forgetRoom(room);
  save(current.filter((item) => item.room !== room));
}

/** How to connect now: with the pass from the last welcome if this computer has one, after a link the person has just opened. */
export function connectLink(entry: Joined): JoinLink {
  const saved = savedRooms().find((item) => item.room === entry.room);
  // The key this computer saw proven comes first: after a handover it is newer than the link's.
  const key = knownKey(entry.room) ?? entry.link.key;
  // A pass saved at another address belongs to a link the room no longer has.
  if (!saved || saved.url !== entry.link.url) return { ...entry.link, key };
  return entry.untried ? { ...entry.link, key, back: saved.token } : { ...linkOf(saved), key };
}

export function useJoined(): Joined[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
