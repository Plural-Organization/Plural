// Which saved session was branched from which. The engine names a fork's parent in its session list
// (`forked_from`); this app also keeps what it saw when it branched, for an older engine that does
// not say, and the prompt the branch was cut before, which the engine does not keep.
import { useSyncExternalStore } from "react";
import { onOtherTab } from "~/lib/otherTabs";

const KEY = "plural.desktop.branches";

export interface BranchNote {
  parent: string;
  /** The prompt the branch starts before, as the room showed it. */
  at: string | null;
  /** Sent again in the branch once it opens: a retry. */
  retry: boolean;
  createdAt: string;
  /** The prompt it was cut before, by id, for an engine that does not say. */
  before?: string | null;
  /** Made by editing that prompt: a version of it. */
  edit?: boolean;
  /** The branch's own prompt for that cut, once it was seen. */
  anchor?: string | null;
}

type Notes = Record<string, BranchNote>;

let notes: Notes = read();
const listeners = new Set<() => void>();
onOtherTab([KEY], () => {
  notes = read();
  listeners.forEach((listener) => listener());
});

function read(): Notes {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Notes) : {};
  } catch {
    return {};
  }
}

export function rememberBranch(room: string, note: BranchNote): void {
  notes = { ...notes, [room]: note };
  try {
    localStorage.setItem(KEY, JSON.stringify(notes));
  } catch {
    // The engine still knows the parent; only the branch point is lost.
  }
  listeners.forEach((listener) => listener());
}

/** The prompt a branch answered its cut with, once the branch shows it; `known` is what the
 * engine says of a branch this app did not make. */
export function rememberAnchor(room: string, anchor: string, known: BranchNote): void {
  const note = notes[room] ?? known;
  if (note.anchor === anchor) return;
  rememberBranch(room, { ...note, anchor });
}

// Where to put a message on screen once another version of it opens, by room.
const scrolls = new Map<string, { promptId: string | null; top: number }>();

export function queueScroll(room: string, place: { promptId: string | null; top: number }): void {
  scrolls.set(room, place);
}

/** The place waiting for `room`; `done` drops it once it was used. */
export function takeScroll(room: string, done: boolean): { promptId: string | null; top: number } | null {
  const place = scrolls.get(room) ?? null;
  if (done) scrolls.delete(room);
  return place;
}

export function forgetBranch(room: string): void {
  if (!(room in notes)) return;
  const { [room]: _gone, ...rest } = notes;
  notes = rest;
  try {
    localStorage.setItem(KEY, JSON.stringify(notes));
  } catch {
    // Nothing to keep.
  }
  listeners.forEach((listener) => listener());
}

export function useBranchNotes(): Notes {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => notes,
  );
}

// A prompt to send in a branch as soon as it opens, by room: "retry from here", or an edit.
export interface Resend {
  text: string;
  attachments: string[];
}

const resend = new Map<string, Resend>();

export function queueResend(room: string, text: string, attachments: string[] = []): void {
  resend.set(room, { text, attachments });
}

export function takeResend(room: string): Resend | null {
  const queued = resend.get(room) ?? null;
  resend.delete(room);
  return queued;
}

export interface Lineage {
  room: string;
  title: string;
  updatedAt: string;
  createdAt: string;
  parent: string | null;
}

export interface BranchNode extends Lineage {
  at: string | null;
  children: BranchNode[];
  depth: number;
}

/** Each session's parent: the engine's word first, this app's notes for what the engine does not say. */
export function parentOf(room: string, engineParent: string | null | undefined, known: Notes): string | null {
  return engineParent ?? known[room]?.parent ?? null;
}

/** The whole family `room` belongs to, from its oldest ancestor down, newest branches last. */
export function familyOf(room: string, sessions: Lineage[], known: Notes): BranchNode | null {
  const byRoom = new Map(sessions.map((session) => [session.room, session]));
  if (!byRoom.has(room)) return null;
  let top = room;
  const seen = new Set<string>([top]);
  for (;;) {
    const parent = byRoom.get(top)?.parent ?? null;
    if (parent === null || !byRoom.has(parent) || seen.has(parent)) break;
    seen.add(parent);
    top = parent;
  }
  const childrenOf = new Map<string, Lineage[]>();
  for (const session of sessions) {
    if (session.parent === null || session.room === top) continue;
    const list = childrenOf.get(session.parent) ?? [];
    list.push(session);
    childrenOf.set(session.parent, list);
  }
  const visited = new Set<string>();
  const build = (session: Lineage, depth: number): BranchNode => {
    visited.add(session.room);
    const kids = (childrenOf.get(session.room) ?? []).filter((kid) => !visited.has(kid.room)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { ...session, at: known[session.room]?.at ?? null, depth, children: kids.map((kid) => build(kid, depth + 1)) };
  };
  return build(byRoom.get(top)!, 0);
}

export function flatten(node: BranchNode): BranchNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

/** One line of a prompt, short enough for a menu row or a title. */
export function oneLine(text: string, limit = 60): string {
  const line = text.split("\n").map((part) => part.trim()).find(Boolean) ?? "";
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
}
