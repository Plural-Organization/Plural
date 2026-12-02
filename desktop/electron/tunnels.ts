// The tunnel programs a session can share through (cloudflared, ngrok): which are installed, their
// version, and whether ngrok has the account token it needs. The tunnel itself is the engine's.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { TUNNEL_KINDS, type TunnelKind } from "@plural/engine/tunnel";

export interface TunnelTool {
  kind: TunnelKind;
  /** Where the program is, or null when it is not on PATH. */
  path: string | null;
  version: string | null;
  /** What stops it from opening a tunnel now: not installed, or ngrok without its token. */
  problem: "missing" | "no-token" | null;
  /** It can open a tunnel now (no problem). */
  ready: boolean;
  install: string;
  setup: string | null;
}

const INSTALL: Record<TunnelKind, string> = {
  cloudflared: "brew install cloudflared",
  ngrok: "brew install ngrok",
};

function which(name: string): string | null {
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) {
    const file = join(dir, name);
    if (dir && existsSync(file)) return file;
  }
  return null;
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 5000 }, (_error, stdout, stderr) => resolve(`${stdout}\n${stderr}`.trim()));
  });
}

/** "ngrok version 3.33.0" and "cloudflared version 2026.3.0 (built …)" both give the number. */
export function versionOf(text: string): string | null {
  return /version\s+v?([0-9][\w.+-]*)/i.exec(text)?.[1] ?? null;
}

/** ngrok runs only with an account token, from its config file or NGROK_AUTHTOKEN. */
async function ngrokHasToken(path: string): Promise<boolean> {
  if ((process.env["NGROK_AUTHTOKEN"] ?? "").trim() !== "") return true;
  const checked = await run(path, ["config", "check"]);
  const file = /configuration file at (.+)$/m.exec(checked)?.[1]?.trim();
  if (!file || !existsSync(file)) return false;
  try {
    return /^\s*authtoken:\s*\S+/m.test(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
}

export async function tunnelTools(): Promise<TunnelTool[]> {
  return Promise.all(
    TUNNEL_KINDS.map(async (kind): Promise<TunnelTool> => {
      const path = which(kind);
      const setup = kind === "ngrok" ? "ngrok config add-authtoken <token>" : null;
      if (path === null) return { kind, path, version: null, problem: "missing", ready: false, install: INSTALL[kind], setup };
      const version = versionOf(await run(path, ["--version"]));
      const problem = kind === "ngrok" && !(await ngrokHasToken(path)) ? "no-token" : null;
      return { kind, path, version, problem, ready: problem === null, install: INSTALL[kind], setup };
    }),
  );
}

/** The engine's failure text, made readable: ngrok's JSON log lines become their message. */
export function tunnelError(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      if (!line.trim().startsWith("{")) return line;
      try {
        const entry = JSON.parse(line) as Record<string, unknown>;
        const said = entry["err"] ?? entry["msg"];
        return typeof said === "string" ? said : line;
      } catch {
        return line;
      }
    })
    .map((line) => line.replace(/^\S+ (INF|ERR|WRN) /, "").trim())
    .filter((line, index, all) => line !== "" && all.indexOf(line) === index)
    .join("\n")
    .slice(0, 600);
}
