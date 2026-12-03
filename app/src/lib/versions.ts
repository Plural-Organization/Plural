// A prompt's versions, as Claude.ai shows them under an edited message. Editing a prompt forks
// the session right before it and sends the new text there, so each version is a session: the
// one the prompt was first sent in, and every fork cut before that prompt (the engine names the
// cut as `forked_before`). In a fork, the version is the first prompt sent after the fork was made.

export interface VersionSession {
  room: string;
  /** The session it was forked from. */
  parent: string | null;
  /** The prompt of the parent it was cut before. */
  before: string | null;
  /** Its own prompt that answers that cut, once known. */
  anchor: string | null;
  createdAt: string;
  /** A plain branch (no prompt sent again) is a branch, not a version. */
  branch: boolean;
}

export interface Version {
  room: string;
  /** The prompt in that session, when known. */
  promptId: string | null;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** When an id the engine made was made, from the ULID at its end; null for anything else. */
export function idTime(id: string): number | null {
  const ulid = id.slice(-26).toUpperCase();
  if (ulid.length !== 26) return null;
  let time = 0;
  for (const char of ulid.slice(0, 10)) {
    const digit = CROCKFORD.indexOf(char);
    if (digit < 0) return null;
    time = time * 32 + digit;
  }
  return time;
}

/** A fork's own prompt for its cut: the first prompt sent after the fork was made. The copied
 * history keeps the parent's ids, which are all older. */
export function anchorOf(promptIds: string[], createdAt: string): string | null {
  const made = Date.parse(createdAt);
  if (Number.isNaN(made)) return null;
  // The engine's clock and the id's clock are the same machine's; a second of slack covers rounding.
  return promptIds.find((id) => (idTime(id) ?? -Infinity) >= made - 1000) ?? null;
}

const isVersion = (session: VersionSession) => !session.branch && session.parent !== null && session.before !== null;

/** Every version of prompt `promptId` in session `room`, the original first, then by when each
 * was made. One entry means the prompt was never edited. */
export function versionsOf(room: string, promptId: string, sessions: VersionSession[]): Version[] {
  const byRoom = new Map(sessions.map((session) => [session.room, session]));
  // Up to the original: a fork's own prompt is a version of the prompt it was cut before.
  let top: Version = { room, promptId };
  const seen = new Set<string>([room]);
  for (;;) {
    const session = byRoom.get(top.room);
    if (session === undefined || !isVersion(session) || session.anchor === null || session.anchor !== top.promptId || seen.has(session.parent!)) break;
    seen.add(session.parent!);
    top = { room: session.parent!, promptId: session.before };
  }
  const found: Version[] = [];
  const visited = new Set<string>();
  const collect = (version: Version) => {
    if (visited.has(version.room)) return;
    visited.add(version.room);
    found.push(version);
    if (version.promptId === null) return;
    for (const child of sessions) {
      if (isVersion(child) && child.parent === version.room && child.before === version.promptId) collect({ room: child.room, promptId: child.anchor });
    }
  };
  collect(top);
  const made = (version: Version) => byRoom.get(version.room)?.createdAt ?? "";
  const [original, ...rest] = found;
  return original === undefined ? [] : [original, ...rest.sort((a, b) => made(a).localeCompare(made(b)))];
}
