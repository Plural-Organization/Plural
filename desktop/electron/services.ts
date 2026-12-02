// What the app asks Plural's engine (`plural-host`) for, outside a session: is it installed, which
// account this computer is linked to, which AI providers it can use and what each still needs.
import { spawn, type ChildProcess } from "node:child_process";
import { hostCommand } from "@plural/engine/host-process";
import { cached, engineSlots, forgetAnswers } from "./coalesce";

export interface RunResult {
  code: number | null;
  out: string;
  err: string;
}

/** One plural-host command to the end, with text for its stdin if given. */
export function run(args: string[], input: string | null = null, timeoutMs = 120_000): Promise<RunResult> {
  // Anything but a plain read may change what the cached answers say.
  const reads = (args[0] === "whoami" && args.length <= 2) || (args[0] === "agent" && args[1] === "list") || (args[0] === "team" && args[1] === "list");
  if (!reads) forgetAnswers();
  return engineSlots(() => spawnRun(args, input, timeoutMs));
}

function spawnRun(args: string[], input: string | null, timeoutMs: number): Promise<RunResult> {
  const [command, ...prefix] = hostCommand();
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(command as string, [...prefix, ...args], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1", COLUMNS: "200" } });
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

async function engineNow(): Promise<{ engine: Engine; account: Account }> {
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
    return { engine: { installed: true, command, problem: lastLine(result) || "plural-host answered with something unexpected" }, account: { linked: false, email: null, expiresAt: null } };
  }
}

/** Sign-in as `plural login` does it: a code the person confirms in the browser. */
export class Login {
  private child: ChildProcess | null = null;

  start(onEvent: (event: { url?: string; code?: string; email?: string; error?: string }) => void): void {
    this.cancel();
    const [command, ...prefix] = hostCommand();
    const child = spawn(command as string, [...prefix, "login", "--json", "--no-daemon"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PYTHONUNBUFFERED: "1" } });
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

/** The provider catalog `plural agent list --json` prints, untouched. */
export const catalog = cached(catalogNow, 5000);

async function catalogNow(): Promise<unknown> {
  const result = await run(["agent", "list", "--json"], null, 60_000);
  if (result.code !== 0) throw new Error(lastLine(result) || "could not read the providers");
  return JSON.parse(result.out);
}

async function step(args: string[], input: string | null = null, timeoutMs?: number): Promise<{ ok: boolean; message: string }> {
  const result = await run(args, input, timeoutMs);
  return { ok: result.code === 0, message: lastLine(result) };
}

export const agent = {
  key: (provider: string, key: string) => step(["agent", "key", provider], `${key.trim()}\n`),
  forgetKey: (provider: string) => step(["agent", "key", provider, "--clear"]),
  use: (provider: string, model: string | null) => step(["agent", "use", provider, ...(model ? ["--model", model] : [])]),
  test: (provider: string, model: string | null) => step(["agent", "test", provider, ...(model ? ["--model", model] : [])], null, 120_000),
  install: (part: string) => step(["agent", "install", part], null, 600_000),
  signIn: (tool: string) => step(["agent", "sign-in", tool]),
};


export interface TeamInfo {
  id: string;
  name: string;
  as: string;
  role: string;
  relay: string;
  current: boolean;
}

/** The teams this computer is in, and which one new sessions show to. */
export const teams = cached(teamsNow, 3000);

async function teamsNow(): Promise<TeamInfo[]> {
  const result = await run(["team", "list", "--json"], null, 30_000);
  try {
    const parsed = JSON.parse(result.out.trim().split("\n").at(-1) ?? "[]") as TeamInfo[];
    return Array.isArray(parsed) ? parsed.map(({ id, name, as, role, relay, current }) => ({ id, name, as, role, relay: relay ?? "", current: Boolean(current) })) : [];
  } catch {
    return [];
  }
}

/** Makes a team the current one: sessions started from now on show to it. */
export async function useTeam(id: string): Promise<{ ok: boolean; message: string }> {
  const result = await run(["team", "use", id], null, 30_000);
  return { ok: result.code === 0, message: (result.code === 0 ? result.out : result.err || result.out).trim().split("\n").at(-1) ?? "" };
}

/** Why a team command failed, sorted so the app can say what to do next. */
export type TeamProblem = "signin" | "bad-code" | "name-taken" | "owner" | "full" | "unreachable" | "no-team" | "not-member" | "expired" | "tunnel-closed" | "bad-name" | "other";

export type TeamFailure = { ok: false; problem: TeamProblem; message: string };

function teamFailure(result: RunResult): TeamFailure {
  const message = lastLine(result) || "plural-host stopped without saying why";
  const text = message.toLowerCase();
  const problem: TeamProblem =
    result.err === "not-installed" ? "other"
    : /signed in|sign in|account proof/.test(text) ? "signin"
    : /invite code is wrong|not a team id/.test(text) ? "bad-code"
    : /already in the team|belongs to someone else/.test(text) ? "name-taken"
    : /owner cannot leave|only the team owner/.test(text) ? "owner"
    : /is full|too many|cannot take more teams/.test(text) ? "full"
    : /tunnel .* is closed|its tunnel is closed/.test(text) ? "tunnel-closed"
    : /did not answer|cannot reach/.test(text) ? "unreachable"
    : /not in a team/.test(text) ? "no-team"
    : /not a member of this team/.test(text) ? "not-member"
    : /certificate has expired/.test(text) ? "expired"
    : /a name is 1 to 32/.test(text) ? "bad-name"
    : "other";
  return { ok: false, problem, message };
}

const MEMBER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
const RELAY = /^wss?:\/\/[^\s/]+\/?$/;

/** Makes a team with this computer as its owner, and its first invite code. */
export async function teamCreate(name: string, member: string): Promise<{ ok: true; team: string; code: string; relay: string } | TeamFailure> {
  const team = name.trim();
  if (team.length < 1 || team.length > 60) return { ok: false, problem: "other", message: "A team name is 1 to 60 characters" };
  if (!MEMBER_NAME.test(member)) return { ok: false, problem: "bad-name", message: "That name cannot be used" };
  const result = await run(["team", "create", team, "--as", member, "--json"], null, 60_000);
  if (result.code !== 0) return teamFailure(result);
  try {
    const line = result.out.split("\n").reverse().find((text) => text.trim().startsWith("{")) ?? "";
    const parsed = JSON.parse(line) as { team: string; code: string; relay: string };
    return { ok: true, team: parsed.team, code: parsed.code, relay: parsed.relay };
  } catch {
    return { ok: false, problem: "other", message: lastLine(result) || "plural-host answered with something unexpected" };
  }
}

/** Joins the team an invite code is for; it becomes the current team. */
export async function teamJoin(code: string, member: string, relay: string | null): Promise<{ ok: true; message: string } | TeamFailure> {
  if (!/^[A-Za-z0-9-]{4,64}$/.test(code)) return { ok: false, problem: "bad-code", message: "That is not an invite code" };
  if (!MEMBER_NAME.test(member)) return { ok: false, problem: "bad-name", message: "That name cannot be used" };
  if (relay !== null && !RELAY.test(relay)) return { ok: false, problem: "other", message: "That relay address is not wss://host or ws://host:port" };
  const result = await run(["team", "join", code, "--as", member, ...(relay ? ["--relay", relay] : [])], null, 60_000);
  return result.code === 0 ? { ok: true, message: lastLine(result) } : teamFailure(result);
}

/** A reusable invite code for the current team, and the line a teammate runs in a terminal. */
export async function teamInvite(): Promise<{ ok: true; code: string; command: string; permanent: boolean } | TeamFailure> {
  const result = await run(["team", "invite"], null, 30_000);
  if (result.code !== 0) return teamFailure(result);
  const code = /Invite code (\S+?),/.exec(result.out)?.[1];
  const command = /Teammates run: (.+)/.exec(result.out)?.[1]?.trim();
  if (!code) return { ok: false, problem: "other", message: lastLine(result) || "plural-host sent no invite code" };
  return { ok: true, code, command: command ?? `plural team join ${code}`, permanent: /does not expire/.test(result.out) };
}

export interface TeamMember {
  name: string;
  role: "owner" | "member";
}

/** Who is in the current team, as the relay lists them. */
export async function teamMembers(): Promise<{ ok: true; team: string; members: TeamMember[] } | TeamFailure> {
  const result = await run(["team", "members"], null, 30_000);
  if (result.code !== 0) return teamFailure(result);
  const lines = result.out.split("\n").filter((line) => line.trim() !== "");
  const team = lines[0]?.trim() ?? "";
  const members = lines.slice(1).flatMap((line): TeamMember[] => {
    const match = /^\s+(\S+)(\s+owner)?\s*$/.exec(line);
    return match ? [{ name: match[1]!, role: match[2] ? "owner" : "member" }] : [];
  });
  return { ok: true, team, members };
}

/** Leaves the current team: its sessions stop showing here, and this computer's stop showing there.
 * `local` is true when the relay had already dropped this computer, so only this computer forgot it. */
export async function teamLeave(): Promise<{ ok: true; message: string; local: boolean } | TeamFailure> {
  const result = await run(["team", "leave"], null, 30_000);
  if (result.code !== 0) return teamFailure(result);
  const message = lastLine(result);
  return { ok: true, message, local: /this computer only/.test(message) };
}
