// What the app asks Plural's engine (`plural`) for, outside a session: is it installed, which
// account this computer is linked to, which AI providers it can use and what each still needs.
import { spawn, type ChildProcess } from "node:child_process";
import { hostCommand } from "@plural/engine/host-process";
import { cached, engineSlots, forgetAnswers } from "./coalesce";

export interface RunResult {
  code: number | null;
  out: string;
  err: string;
}

/** One plural command to the end, with text for its stdin if given. */
export function run(args: string[], input: string | null = null, timeoutMs = 120_000): Promise<RunResult> {
  // Anything but a plain read may change what the cached answers say.
  const reads = args[0] === "whoami" && args.length <= 2;
  if (!reads) forgetAnswers();
  const done = engineSlots(() => spawnRun(args, input, timeoutMs));
  // And one read meanwhile says how it was before.
  return reads ? done : done.finally(forgetAnswers);
}

function spawnRun(args: string[], input: string | null, timeoutMs: number): Promise<RunResult> {
  const [command, ...prefix] = hostCommand();
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(command as string, [...prefix, ...args], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...process.env, NO_COLOR: "1", COLUMNS: "200" } });
    } catch (error) {
      resolve({ code: -1, out: "", err: String(error) });
      return;
    }
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: error.code === "ENOENT" ? "not-installed" : error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
    if (input !== null) child.stdin?.write(input);
    child.stdin?.end();
  });
}

function lastLine(result: RunResult): string {
  const text = (result.err.trim() || result.out.trim()).split("\n").filter(Boolean);
  return (text.at(-1) ?? "").replace(/\x1b\[[0-9;]*m/g, "");
}

export interface Engine {
  installed: boolean;
  command: string;
  problem: string | null;
}

export interface Account {
  linked: boolean;
  email: string | null;
  expiresAt: string | null;
}

export const engine = cached(engineNow, 3000);

async function engineNow(): Promise<{ engine: Engine; account: Account | null }> {
  const result = await run(["whoami", "--json"], null, 30_000);
  const command = hostCommand().join(" ");
  if (result.err === "not-installed") {
    return { engine: { installed: false, command, problem: null }, account: { linked: false, email: null, expiresAt: null } };
  }
  try {
    const line = result.out.split("\n").reverse().find((text) => text.trim().startsWith("{")) ?? "";
    const parsed = JSON.parse(line) as { linked?: boolean; email?: string; certificate_expires_at?: string };
    return {
      engine: { installed: true, command, problem: null },
      account: { linked: parsed.linked === true, email: parsed.email ?? null, expiresAt: parsed.certificate_expires_at ?? null },
    };
  } catch {
    return { engine: { installed: true, command, problem: lastLine(result) || "plural answered with something unexpected" }, account: null };
  }
}

/** Sign-in as `plural login` does it: a code the person confirms in the browser. */
export class Login {
  private child: ChildProcess | null = null;

  start(onEvent: (event: { url?: string; code?: string; email?: string; error?: string }) => void): void {
    this.cancel();
    const [command, ...prefix] = hostCommand();
    const child = spawn(command as string, [...prefix, "login", "--json", "--no-daemon"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, PYTHONUNBUFFERED: "1" } });
    this.child = child;
    let buffered = "";
    let finished = false;
    let errors = "";
    child.stderr?.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    child.stdout?.on("data", (chunk: Buffer) => {
      buffered += chunk.toString();
      for (;;) {
        const end = buffered.indexOf("\n");
        if (end === -1) break;
        const line = buffered.slice(0, end).trim();
        buffered = buffered.slice(end + 1);
        if (!line.startsWith("{")) continue;
        const event = JSON.parse(line) as { url?: string; code?: string; email?: string; error?: string };
        if (event.email || event.error) finished = true;
        // Asked again as soon as this is told: an answer from before would say "not signed in".
        if (event.email) forgetAnswers();
        onEvent(event);
      }
    });
    child.on("error", (error) => onEvent({ error: error.message }));
    child.on("close", (code) => {
      if (this.child === child) this.child = null;
      if (!finished && code !== null && code !== 0 && code !== 130) onEvent({ error: errors.trim().split("\n").at(-1) || `sign-in stopped (exit ${code})` });
    });
  }

  cancel(): void {
    this.child?.kill("SIGINT");
    this.child = null;
  }
}

export async function logout(): Promise<void> {
  await run(["logout"], null, 30_000);
}
