import { lstatSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { dataDir } from "./paths";
import { routeOf } from "./daemon-routes";

// What the main process does for a page of the desktop app (ADR 0022): check that the call is one the
// page may make, send it to the daemon over its socket and hand the answer back. It never throws: a
// call that cannot be made is a reply with status 0 and an error body, which the page turns into an error.

export interface ForwardReply {
  /** The daemon's status; 0 when the call was not made. */
  status: number;
  body: unknown;
}

export const MAX_REQUEST_BYTES = 64 * 1024;
export const MAX_REPLY_BYTES = 8 * 1024 * 1024;

export function daemonSocketPath(environment: Record<string, string | undefined> = process.env): string {
  return environment["PLURAL_DAEMON_SOCKET"] ?? join(dataDir(environment), "daemon.sock");
}

const refused = (code: string, message: string): ForwardReply => ({ status: 0, body: { error: { code, message } } });

/**
 * Whether the socket is the user's own and closed to others. The daemon makes it so; a program that
 * put something else at that path would receive what the page sends.
 */
export function socketProblem(path: string, uid: number | null = process.getuid?.() ?? null): string | null {
  let info;
  try {
    info = lstatSync(path);
  } catch {
    return "Plural's engine is not running on this computer.";
  }
  if (!info.isSocket()) return `${path} is not a socket.`;
  if (uid !== null && info.uid !== uid) return `${path} belongs to another user.`;
  if ((info.mode & 0o077) !== 0) return `${path} is open to other users.`;
  return null;
}

export interface ForwardOptions {
  socket?: string;
  uid?: number | null;
  /** A shorter wait than the route's, for tests. */
  timeoutMs?: number;
}

export async function forward(asked: unknown, options: ForwardOptions = {}): Promise<ForwardReply> {
  if (typeof asked !== "object" || asked === null) return refused("bad_request", "That is not a request.");
  const { method, path, body } = asked as { method?: unknown; path?: unknown; body?: unknown };
  if (typeof method !== "string" || typeof path !== "string") return refused("bad_request", "That is not a request.");
  const route = routeOf(method, path);
  if (route === null) return refused("not_allowed", "The app may not ask the engine for that.");
  let payload: string | null = null;
  if (body !== undefined) {
    try {
      payload = JSON.stringify(body) ?? null;
    } catch {
      return refused("bad_request", "That body is not JSON.");
    }
    if (payload !== null && Buffer.byteLength(payload) > MAX_REQUEST_BYTES) return refused("too_large", "That request is too large.");
  }
  const socket = options.socket ?? daemonSocketPath();
  const problem = socketProblem(socket, options.uid);
  if (problem !== null) return refused("unreachable", problem);
  return new Promise<ForwardReply>((resolve) => {
    let settled = false;
    const done = (reply: ForwardReply) => {
      if (!settled) {
        settled = true;
        resolve(reply);
      }
    };
    const call = httpRequest(
      {
        socketPath: socket,
        path,
        method,
        // The host name means nothing on a socket; the daemon's checks for the web do not apply here.
        headers: { host: "localhost", ...(payload === null ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }) },
        timeout: Math.min(route.timeoutMs, options.timeoutMs ?? route.timeoutMs),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_REPLY_BYTES) {
            call.destroy();
            done(refused("too_large", "The engine's answer is too large."));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (text === "" || response.statusCode === 204) return done({ status: response.statusCode ?? 0, body: undefined });
          try {
            done({ status: response.statusCode ?? 0, body: JSON.parse(text) as unknown });
          } catch {
            done({ status: response.statusCode ?? 0, body: undefined });
          }
        });
        response.on("error", () => done(refused("unreachable", "The engine stopped answering.")));
      },
    );
    call.on("timeout", () => {
      call.destroy();
      done(refused("timeout", "The engine did not answer in time."));
    });
    call.on("error", () => done(refused("unreachable", "Plural's engine cannot be reached.")));
    if (payload !== null) call.write(payload);
    call.end();
  });
}
