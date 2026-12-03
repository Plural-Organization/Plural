import { spawn as spawnProcess, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { daemonSocketPath, forward, sendTrusted, socketProblem, type ForwardOptions, type ForwardReply } from "./daemon-forward";
import { freePort, hostCommand } from "./host-process";
import { dataDir } from "./paths";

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
  const [command, ...prefix] = options.command ?? hostCommand();
  // An older daemon holds the usual port and has no socket: this one takes another, so the web client
  // keeps the one it knows.
  const taken = await (options.portTaken ?? (() => listening(DEFAULT_PORT)))();
  const port = options.port ?? (taken ? await freePort() : DEFAULT_PORT);
  const log = options.log ?? join(dataDir(), "daemon.log");
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  const output = openSync(log, "a", 0o600);
  let child: ChildProcess;
  let exited: number | null = null;
  try {
    child = (options.spawn ?? spawnProcess)(command as string, [...prefix, "daemon", "--port", String(port), "--socket", socket], {
      detached: true,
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
  const until = Date.now() + (options.waitMs ?? 15_000);
  while (Date.now() < until) {
    if (await daemonAnswers(socket)) return null;
    if (exited !== null) {
      const said = lastLine(log);
      return said === "" ? `Plural's engine stopped right after it started (exit ${exited}).` : `Plural's engine did not start: ${said}`;
    }
    await pause(100);
  }
  return "Plural's engine did not start in time.";
}

const starting = new Map<string, Promise<string | null>>();

/** Like `ensureDaemon`, for calls that arrive together: the daemon is started once for all of them. */
function ensureOnce(options: StartOptions): Promise<string | null> {
  const key = options.socket ?? daemonSocketPath();
  const running = starting.get(key);
  if (running !== undefined) return running;
  const started = ensureDaemon(options).finally(() => starting.delete(key));
  starting.set(key, started);
  return started;
}

/** Makes `call`; when nobody answers, starts the daemon and makes it again. */
async function startingAround(call: () => Promise<ForwardReply>, options: StartOptions): Promise<ForwardReply> {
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
