import { spawn as spawnProcess, type ChildProcess } from "node:child_process";
import { closeSync, openSync, readFileSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { hostAtLeast } from "@plural/client";
import { daemonSocketPath, forward, sendTrusted, socketProblem, type ForwardOptions, type ForwardReply } from "./daemon-forward";
import { freePort, hostCommand } from "./host-process";
import { dataDir } from "./paths";
import { ensurePrivateDir } from "./private-dir";

// Makes sure the daemon is there for the desktop app (ADR 0022): it answers on its socket, or it is
// started, detached, from the same engine the app uses. A daemon the app did not start is never stopped.

export const DEFAULT_PORT = 47831;

export interface StartOptions {
  socket?: string;
  command?: string[];
  /** The loopback port to ask the daemon for; by default 47831, or another when that one is taken. */
  port?: number;
  spawn?: typeof spawnProcess;
  /** Whether something listens on the default port: an older daemon without a socket, or any program. */
  portTaken?: () => Promise<boolean>;
  waitMs?: number;
  log?: string;
}

/** Whether the daemon answers on its socket. */
export async function daemonAnswers(socket: string): Promise<boolean> {
  if (socketProblem(socket) !== null) return false;
  const reply = await forward({ method: "GET", path: "/v1/status" }, { socket, timeoutMs: 3000 });
  return reply.status === 200 && (reply.body as { daemon?: boolean } | undefined)?.daemon === true;
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createConnection({ host: "127.0.0.1", port });
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function lastLine(path: string): string {
  try {
    return readFileSync(path, "utf8").trim().split("\n").at(-1) ?? "";
  } catch {
    return "";
  }
}

/** Null when the daemon answers, else what is wrong, in a sentence for the person. */
export async function ensureDaemon(options: StartOptions = {}): Promise<string | null> {
  const socket = options.socket ?? daemonSocketPath();
  if (await daemonAnswers(socket)) return null;
  const until = Date.now() + (options.waitMs ?? 15_000);
  for (;;) {
    const problem = await startOnce(socket, options, until);
    if (problem !== "again") return problem;
  }
}

/** How long a daemon that found another one starting leaves it to answer, before one more is tried. */
const ANOTHER_ONE_MS = 1000;

/** One try at a daemon, until `until`. "again": it stepped back for another that then did not answer, as one that is just ending does. */
async function startOnce(socket: string, options: StartOptions, until: number): Promise<string | null> {
  const [command, ...prefix] = options.command ?? hostCommand();
  // An older daemon holds the usual port and has no socket: this one takes another, so the web client
  // keeps the one it knows.
  const taken = await (options.portTaken ?? (() => listening(DEFAULT_PORT)))();
  const port = options.port ?? (taken ? await freePort() : DEFAULT_PORT);
  const log = options.log ?? join(dataDir(), "daemon.log");
  ensurePrivateDir(dirname(log));
  const output = openSync(log, "a", 0o600);
  const logStart = statSync(log).size;
  let child: ChildProcess;
  let exited: number | null = null;
  try {
    child = (options.spawn ?? spawnProcess)(command as string, [...prefix, "daemon", "--port", String(port), "--socket", socket], {
      detached: true,
      // On Windows a console program started by an app opens a console window unless told not to.
      windowsHide: true,
      stdio: ["ignore", output, output],
    });
  } catch (error) {
    closeSync(output);
    return `Plural's engine could not be started: ${error instanceof Error ? error.message : String(error)}`;
  }
  closeSync(output);
  child.once("exit", (code) => {
    exited = code ?? 1;
  });
  // A program that is not there says so as an error, not as an exit.
  child.once("error", () => {
    exited = 1;
  });
  child.unref();
  let steppedBack: number | null = null;
  while (Date.now() < until) {
    if (await daemonAnswers(socket)) return null;
    // An exit without an error is a daemon that found another one starting: that one is waited for.
    if (exited !== null && exited !== 0) {
      const said = lastLine(log);
      return said === "" ? `Plural's engine stopped right after it started (exit ${exited}).` : `Plural's engine did not start: ${said}`;
    }
    if (exited === 0) {
      steppedBack ??= Date.now();
      if (Date.now() - steppedBack >= ANOTHER_ONE_MS) return "again";
    }
    await pause(100);
  }
  // It is up but does not answer on the socket (it could not make it): one that was not ended here
  // stays for good, and the next call would start one more beside it.
  if (exited === null) endDaemon(child);
  const why = withoutSocket(log, logStart);
  return why === null ? "Plural's engine did not start in time." : `Plural's engine started without a way for the app to reach it: ${why}`;
}

/** Ends a daemon this process started, and what it started (it was detached into a group of its own). */
function endDaemon(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGTERM");
      return;
    } catch {
      // Not a group leader, or already gone: try the process itself.
    }
  }
}

/** The reason a daemon gave for having no socket, from what it wrote to its log after `from`: an earlier daemon's reason may be long fixed. */
function withoutSocket(log: string, from: number): string | null {
  const marker = "No socket for apps on this computer:";
  try {
    const line = readFileSync(log).subarray(from).toString("utf8").split("\n").reverse().find((entry) => entry.includes(marker));
    return line === undefined ? null : line.slice(line.indexOf(marker) + marker.length).trim().replace(/\u001b\[[0-9;]*m/g, "");
  } catch {
    return null;
  }
}

const starting = new Map<string, Promise<string | null>>();

/** After a start that failed, the next ones wait: a few seconds, then longer, never the page's own rhythm. */
const FIRST_COOLDOWN_MS = 30_000;
const LONGEST_COOLDOWN_MS = 10 * 60_000;
const failed = new Map<string, { problem: string; until: number; wait: number }>();

/** Forgets what failed, so the next call may start the daemon at once (after the person fixed something). */
export function forgetFailedStarts(): void {
  failed.clear();
}

/** Like `ensureDaemon`, for calls that arrive together: the daemon is started once for all of them. */
function ensureOnce(options: StartOptions): Promise<string | null> {
  const key = options.socket ?? daemonSocketPath();
  const running = starting.get(key);
  if (running !== undefined) return running;
  const before = failed.get(key);
  // The same problem, said again, without starting one more daemon for it.
  if (before !== undefined && Date.now() < before.until) return Promise.resolve(before.problem);
  const started = ensureDaemon(options)
    .then((problem) => {
      if (problem === null) failed.delete(key);
      else {
        const wait = Math.min(before === undefined ? FIRST_COOLDOWN_MS : before.wait * 2, LONGEST_COOLDOWN_MS);
        failed.set(key, { problem, until: Date.now() + wait, wait });
      }
      return problem;
    })
    .finally(() => starting.delete(key));
  starting.set(key, started);
  return started;
}

/** Old daemons being replaced, by socket: calls wait for the one that comes after. */
const replacing = new Map<string, Promise<unknown>>();

/** Makes `call`; when nobody answers, starts the daemon and makes it again. */
async function startingAround(call: () => Promise<ForwardReply>, options: StartOptions): Promise<ForwardReply> {
  await replacing.get(options.socket ?? daemonSocketPath());
  const first = await call();
  if (first.status !== 0 || (first.body as { error?: { code?: string } }).error?.code !== "unreachable") return first;
  const problem = await ensureOnce(options);
  if (problem !== null) return { status: 0, body: { error: { code: "unreachable", message: problem } } };
  return call();
}

/**
 * `forward`, with the daemon started when nobody answers: the first call of a session starts it and
 * waits for it, and goes through once it is there.
 */
export function forwardStarting(asked: unknown, options: StartOptions & ForwardOptions = {}): Promise<ForwardReply> {
  return startingAround(() => forward(asked, options), options);
}

/** The same for the main process's own calls, which are not limited to what a page may ask. */
export function sendStarting(asked: unknown, options: StartOptions & ForwardOptions = {}): Promise<ForwardReply> {
  return startingAround(() => sendTrusted(asked, options), options);
}

export type Replaced = "none" | "current" | "declined" | "replaced";

export interface ReplaceOptions extends StartOptions {
  /** The version of the engine the app carries. A daemon at this version or newer is left alone. */
  expected: string;
  /** Asked before the old daemon ends, unless no room runs on it; the count is null when it cannot be known. False leaves it be. */
  confirm?: (rooms: number | null) => Promise<boolean>;
  /** Ends the old daemon and the rooms it started; by default the app's own engine does, with `stop --daemon`. */
  stop?: () => Promise<void>;
}

/** The version of the daemon on the socket; null when none answers. One on the usual port alone can be another person's, or of another data directory. */
async function runningVersion(socket: string): Promise<{ version: string; rooms: () => Promise<number | null> } | null> {
  const found = await sendTrusted({ method: "GET", path: "/v1/status" }, { socket, timeoutMs: 3000 });
  const body = found.body as { daemon?: boolean; version?: string } | undefined;
  if (found.status !== 200 || body?.daemon !== true) return null;
  return {
    version: body.version ?? "",
    rooms: async () => {
      const rooms = await sendTrusted({ method: "GET", path: "/v1/rooms" }, { socket, timeoutMs: 3000 });
      const list = (rooms.body as { rooms?: unknown[] } | undefined)?.rooms;
      return rooms.status === 200 && Array.isArray(list) ? list.length : null;
    },
  };
}

/**
 * The daemon outlives the app, so after the app is updated the one running may still be the old engine, and it would go on
 * answering with what it knew. When it is older than `expected` it is ended (after a yes, when rooms run on it); the next call
 * starts the engine the app carries. A daemon at the same version or newer is never touched. Calls made meanwhile wait.
 */
export function replaceStaleDaemon(options: ReplaceOptions): Promise<Replaced> {
  const socket = options.socket ?? daemonSocketPath();
  const replaced = replaceIfOlder(socket, options);
  const settled = replaced.then(() => undefined, () => undefined).finally(() => replacing.delete(socket));
  replacing.set(socket, settled);
  return replaced;
}

async function replaceIfOlder(socket: string, options: ReplaceOptions): Promise<Replaced> {
  const running = await runningVersion(socket);
  if (running === null) return "none";
  if (hostAtLeast(running.version, options.expected)) return "current";
  const rooms = await running.rooms();
  if (rooms !== 0 && options.confirm !== undefined && !(await options.confirm(rooms))) return "declined";
  await (options.stop ?? (() => stopDaemons(options.command)))();
  const until = Date.now() + (options.waitMs ?? 15_000);
  while (Date.now() < until) {
    // One of this version answering is the next daemon: the old one is gone.
    const now = await runningVersion(socket);
    if (now === null || hostAtLeast(now.version, options.expected)) return "replaced";
    await pause(100);
  }
  return "replaced";
}

/** `plural stop --daemon` of the engine the app carries: the daemon of this data directory and what it started, not a room a terminal runs nor another data directory's daemon. */
function stopDaemons(command?: string[]): Promise<void> {
  const [program, ...prefix] = command ?? hostCommand();
  return new Promise((resolve) => {
    const child = spawnProcess(program as string, [...prefix, "stop", "--daemon"], { stdio: "ignore", windowsHide: true });
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    child.once("error", () => resolve());
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
