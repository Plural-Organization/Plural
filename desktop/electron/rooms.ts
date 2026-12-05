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
const RESUME = /^\/v1\/sessions\/[^/]+\/resume$/;
const STOP = /^\/v1\/rooms\/([^/]+)$/;
const DELETE = /^\/v1\/sessions\/([^/]+)$/;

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
      const resumed = RESUME.test(path);
      if (START.test(path) || TAKE_OVER.test(path) || resumed) {
        this.rooms.add(room);
        return { resumed, local: START.test(path) && (asked.body as { local?: unknown } | undefined)?.local === true };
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
