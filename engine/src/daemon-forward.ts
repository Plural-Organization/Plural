import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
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

/** The header a request through a door file's port carries the secret in. */
export const DOOR_HEADER = "x-plural-door";

export interface Door {
  port: number;
  secret: string;
}

/**
 * On Windows the path holds a door file, not a socket (ADR 0041): the loopback port the daemon listens
 * on for apps and the secret a request has to carry. Null when there is none that can be read.
 */
export function readDoor(path: string): Door | null {
  try {
    const door = JSON.parse(readFileSync(path, "utf8")) as { port?: unknown; secret?: unknown };
    const { port, secret } = door;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (typeof secret !== "string" || secret.length < 32) return null;
    return { port, secret };
  } catch {
    return null;
  }
}

/**
 * Whether the socket is the user's own and closed to others. The daemon makes it so; a program that
 * put something else at that path would receive what the page sends. On Windows, whether there is a
 * door file: the folder it is in is the person's own, which is what keeps its secret.
 */
export function socketProblem(path: string, uid: number | null = process.getuid?.() ?? null, platform: string = process.platform): string | null {
  if (platform === "win32") return readDoor(path) === null ? "Plural's engine is not running on this computer." : null;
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

const PROOF_PATH = "/door/proof";
const NONCE_HEADER = "x-plural-door-nonce";
const PROOF_BYTES = 64;
const PROOF_WAIT_MS = 3000;

/** What only a holder of the door's secret can say about a number. The daemon computes the same. */
export function doorProof(secret: string, nonce: string): string {
  return createHmac("sha256", secret).update(`plural-door-proof:${nonce}`).digest("hex");
}

/**
 * A connection to the door's port that is known to be the daemon's, or null.
 *
 * A door file outlives a daemon that was killed, and another user's program can take the port it names.
 * So before the secret or anything else is sent, the program behind the port has to prove that it holds
 * the secret: it is sent a number made here and must answer with what only a holder can compute from it.
 * The request then goes over the very connection that proved itself.
 */
export function provenDoor(door: Door, waitMs = PROOF_WAIT_MS): Promise<Socket | null> {
  return new Promise((resolve) => {
    const nonce = randomBytes(24).toString("base64url");
    const socket = connect({ host: "127.0.0.1", port: door.port });
    let got = Buffer.alloc(0);
    let settled = false;
    const done = (proven: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners("data");
      socket.removeAllListeners("error");
      socket.removeAllListeners("close");
      if (!proven) socket.destroy();
      resolve(proven ? socket : null);
    };
    const timer = setTimeout(() => done(false), waitMs);
    socket.on("error", () => done(false));
    socket.on("close", () => done(false));
    socket.on("connect", () => {
      socket.write(`GET ${PROOF_PATH} HTTP/1.1\r\nhost: localhost\r\n${NONCE_HEADER}: ${nonce}\r\nconnection: keep-alive\r\n\r\n`);
    });
    socket.on("data", (chunk: Buffer) => {
      got = Buffer.concat([got, chunk]);
      // The answer is short and of a known size: more than that is not the daemon.
      if (got.length > 4096) return done(false);
      const head = got.indexOf("\r\n\r\n");
      if (head < 0) return;
      const lines = got.subarray(0, head).toString("latin1").split("\r\n");
      const length = lines.find((line) => /^content-length:/i.test(line))?.split(":")[1]?.trim();
      if (!/^HTTP\/1\.1 200\b/.test(lines[0] ?? "") || length !== String(PROOF_BYTES)) return done(false);
      const body = got.subarray(head + 4);
      if (body.length < PROOF_BYTES) return;
      // Exactly the proof and nothing after it: the connection has to be clean for the request.
      if (body.length !== PROOF_BYTES) return done(false);
      const expected = Buffer.from(doorProof(door.secret, nonce), "latin1");
      done(timingSafeEqual(body, expected));
    });
  });
}

export interface ForwardOptions {
  socket?: string;
  uid?: number | null;
  /** A shorter wait than the route's, for tests. */
  timeoutMs?: number;
  /** The system the daemon is reached on; this one unless a test says otherwise. */
  platform?: string;
}

/** The routes the page may use are checked here; the main process's own calls go through `send`. */
export async function forward(asked: unknown, options: ForwardOptions = {}): Promise<ForwardReply> {
  const named = typeof asked === "object" && asked !== null ? (asked as { method?: unknown; path?: unknown }) : {};
  const route = typeof named.method === "string" && typeof named.path === "string" ? routeOf(named.method, named.path) : null;
  // A body is checked against its route's limit: a picture or a voice message is larger than a setting.
  const parsed = parse(asked, route?.maxBytes ?? MAX_REQUEST_BYTES);
  if ("status" in parsed) return parsed;
  if (route === null) return refused("not_allowed", "The app may not ask the engine for that.");
  return send(parsed, { ...options, timeoutMs: Math.min(route.timeoutMs, options.timeoutMs ?? route.timeoutMs) }, route.timeoutMs);
}

interface Parsed {
  method: string;
  path: string;
  payload: string | null;
  idempotencyKey: string | null;
}

function parse(asked: unknown, limit = MAX_REQUEST_BYTES): Parsed | ForwardReply {
  if (typeof asked !== "object" || asked === null) return refused("bad_request", "That is not a request.");
  const { method, path, body, idempotencyKey } = asked as { method?: unknown; path?: unknown; body?: unknown; idempotencyKey?: unknown };
  if (typeof method !== "string" || typeof path !== "string") return refused("bad_request", "That is not a request.");
  let payload: string | null = null;
  if (body !== undefined) {
    try {
      payload = JSON.stringify(body) ?? null;
    } catch {
      return refused("bad_request", "That body is not JSON.");
    }
    if (payload !== null && Buffer.byteLength(payload) > limit) return refused("too_large", "That request is too large.");
  }
  // The one header a request may ask for, and only in the shape the hub accepts.
  if (idempotencyKey !== undefined && !(typeof idempotencyKey === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey))) return refused("bad_request", "That is not a request.");
  return { method, path, payload, idempotencyKey: idempotencyKey ?? null };
}

/**
 * A call of the main process itself, which is not limited to the routes a page may use (it registers
 * the folder the person chose, for one). It still must name a daemon route and carries no header.
 */
export async function sendTrusted(asked: unknown, options: ForwardOptions = {}): Promise<ForwardReply> {
  const parsed = parse(asked);
  if ("status" in parsed) return parsed;
  if (!/^\/v1\/[A-Za-z0-9_./%-]*$/.test(parsed.path)) return refused("bad_request", "That is not an engine route.");
  return send(parsed, options, 3 * 60_000);
}

async function send(parsed: Parsed, options: ForwardOptions, defaultTimeoutMs: number): Promise<ForwardReply> {
  const { method, path, payload, idempotencyKey } = parsed;
  const socket = options.socket ?? daemonSocketPath();
  const platform = options.platform ?? process.platform;
  const problem = socketProblem(socket, options.uid, platform);
  if (problem !== null) return refused("unreachable", problem);
  // Read for each call: a daemon that started again has another port and another secret.
  const door = platform === "win32" ? readDoor(socket) : null;
  if (platform === "win32" && door === null) return refused("unreachable", "Plural's engine is not running on this computer.");
  const proven = door === null ? null : await provenDoor(door, Math.min(PROOF_WAIT_MS, options.timeoutMs ?? PROOF_WAIT_MS));
  if (door !== null && proven === null) return refused("unreachable", "Plural's engine is not running on this computer.");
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
        // The connection that proved itself, and no other: nothing is sent to a port that did not.
        // No `agent` here, not even `false`: Node would make one, and it opens a connection of its own.
        ...(door === null || proven === null ? { socketPath: socket } : { host: "127.0.0.1", port: door.port, createConnection: () => proven }),
        path,
        method,
        // The host name means nothing on a socket; the daemon's checks for the web do not apply here.
        headers: { host: "localhost", ...(door === null ? {} : { [DOOR_HEADER]: door.secret }), ...(payload === null ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }), ...(idempotencyKey === null ? {} : { "idempotency-key": idempotencyKey }) },
        timeout: Math.min(defaultTimeoutMs, options.timeoutMs ?? defaultTimeoutMs),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_REPLY_BYTES) {
            // Settled first: Bun ends the response inside destroy(), and the end would win.
            done(refused("too_large", "The engine's answer is too large."));
            call.destroy();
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
