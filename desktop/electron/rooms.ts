// The rooms this app started on the daemon, and what becomes of them when it quits (ADR 0022).
//
// The daemon outlives the app, so a room the app started would go on running after the window is
// gone. The app ends the rooms it started, as it always has; rooms started anywhere else (the web, a
// terminal) are not its to end.

export interface Reply {
  status: number;
  body: unknown;
}

export interface Asked {
  method?: unknown;
  path?: unknown;
  body?: unknown;
}

export interface Begun {
  /** Continued from a saved session, not new. */
  resumed: boolean;
  /** Stays on this computer, with no relay. */
  local: boolean;
}

const START = /^\/v1\/rooms$/;
const TAKE_OVER = /^\/v1\/rooms\/takeover$/;
// Taking a task of a team starts a session for it (ADR 0058).
const TAKE_TASK = /^\/v1\/tasks\/[^/]+\/take$/;
const RESUME = /^\/v1\/sessions\/[^/]+\/resume$/;
const STOP = /^\/v1\/rooms\/([^/]+)$/;
// A discarded worktree ends its session too, and takes the folder with it (ADR 0044).
const DELETE = /^\/v1\/sessions\/([^/]+)(?:\/worktree)?$/;

/** The calls that start a room when the daemon answers 201. */
const starts = (path: string): boolean => [START, TAKE_OVER, TAKE_TASK, RESUME].some((route) => route.test(path));

/** What a call says about the rooms of this computer, whoever started them; null when it says nothing. */
export type RoomChange = { kind: "started" | "stopped" | "deleted"; room: string } | { kind: "running"; rooms: string[] };

export function roomChange({ method, path }: Asked, reply: Reply): RoomChange | null {
  if (typeof method !== "string" || typeof path !== "string") return null;
  const body = reply.body as { room?: unknown; rooms?: unknown } | undefined;
  if (method === "POST" && (reply.status === 200 || reply.status === 201) && starts(path)) {
    return typeof body?.room === "string" ? { kind: "started", room: body.room } : null;
  }
  if (method === "GET" && reply.status === 200 && START.test(path) && Array.isArray(body?.rooms)) {
    return { kind: "running", rooms: (body.rooms as { room?: unknown }[]).map((item) => String(item.room)) };
  }
  if (method !== "DELETE" || reply.status !== 204) return null;
  const stopped = STOP.exec(path)?.[1];
  if (stopped !== undefined) return { kind: "stopped", room: decodeURIComponent(stopped) };
  const deleted = DELETE.exec(path)?.[1];
  return deleted === undefined ? null : { kind: "deleted", room: decodeURIComponent(deleted) };
}

const WORK = /^\/v1\/tasks\/[^/]+\/change$/;

/** Colleagues' work the daemon fetched to be read (ADR 0060), and the clone each is in: the page names only its commits. */
export class FetchedWork {
  private readonly folders = new Map<string, string>();

  observe({ method, path }: Asked, reply: Reply): void {
    if (method !== "POST" || typeof path !== "string" || !WORK.test(path) || reply.status !== 200) return;
    const { path: folder, base, head } = (reply.body ?? {}) as { path?: unknown; base?: unknown; head?: unknown };
    if (typeof folder === "string") this.folders.set(`${String(base)} ${String(head)}`, folder);
  }

  folder(base: string, head: string): string {
    const found = this.folders.get(`${base} ${head}`);
    if (found === undefined) throw new Error("that work was not fetched here");
    return found;
  }
}

export class StartedHere {
  private readonly rooms = new Set<string>();

  has(room: string): boolean {
    return this.rooms.has(room);
  }

  ids(): string[] {
    return [...this.rooms];
  }

  /**
   * Notes what a call did. Answers what began, when a room did, so the app can count it; null otherwise.
   * A resume the daemon answered with 200 found the room running already: it is not this app's.
   */
  observe(asked: Asked, reply: Reply): Begun | null {
    const { method, path } = asked;
    if (typeof method !== "string" || typeof path !== "string") return null;
    const room = (reply.body as { room?: unknown } | undefined)?.room;
    if (method === "POST" && reply.status === 201 && typeof room === "string") {
      if (starts(path)) {
        this.rooms.add(room);
        return { resumed: RESUME.test(path), local: START.test(path) && (asked.body as { local?: unknown } | undefined)?.local === true };
      }
    }
    if (method === "DELETE" && reply.status === 204) {
      const gone = STOP.exec(path)?.[1] ?? DELETE.exec(path)?.[1];
      if (gone !== undefined) this.rooms.delete(decodeURIComponent(gone));
    }
    return null;
  }

  /** Ends every room this app started. A room that ended already is no failure. */
  async stopAll(send: (asked: { method: "DELETE"; path: string }) => Promise<Reply>): Promise<void> {
    const rooms = this.ids();
    this.rooms.clear();
    await Promise.allSettled(rooms.map((room) => send({ method: "DELETE", path: `/v1/rooms/${encodeURIComponent(room)}` })));
  }
}
