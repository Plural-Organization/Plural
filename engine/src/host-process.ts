import { statSync } from "node:fs";
import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { createServer } from "node:net";
import { ControlLink, type AgentControl } from "./control";

export interface HostHandle {
  room: string;
  guestLink: string;
  hostLink: string;
  /** Where a chat service (Claude, ChatGPT) sends its context to this session; null without a relay. */
  importUrl: string | null;
  /** What the person should know before the agent works here, when this host took a room over. */
  notes: string[];
  version: string;
  control: AgentControl;
  stop: () => Promise<void>;
}

export class HostUnavailable extends Error {}

function fileThere(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * How to run the host: what PLURAL_HOST_CMD says, else `plural` from PATH. The variable is a program,
 * or a program and the words before its arguments (`uv run plural`). A path with a space in it is one
 * program when a file is there: an app installed under "Program Files" or a home folder of two words.
 */
export function hostCommand(isFile: (path: string) => boolean = fileThere): string[] {
  const configured = process.env["PLURAL_HOST_CMD"]?.trim();
  if (!configured) return ["plural"];
  return isFile(configured) ? [configured] : configured.split(/\s+/).filter(Boolean);
}

export function runHostCommand(args: string[], stdio: StdioOptions = "inherit"): ChildProcess {
  const [command, ...prefix] = hostCommand();
  return spawn(command as string, [...prefix, ...args], { stdio, windowsHide: true });
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no free port"))));
    });
  });
}

export async function startLocalHost(args: string[], readyTimeoutMs = 60_000): Promise<HostHandle> {
  const [command, ...prefix] = hostCommand();
  const withPort = args.includes("--port") ? args : [...args, "--port", String(await freePort())];
  const child = spawn(command as string, [...prefix, "host", "--json", ...withPort], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let errors = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    errors += chunk.toString();
  });
  const link = new ControlLink((line) => child.stdin?.write(line) ?? false);
  child.on("exit", () => link.close());
  const ready = await new Promise<{ room: string; guest_link: string; host_link: string; import_url?: string | null; notes?: string[]; version: string }>(
    (resolve, reject) => {
      const timer = setTimeout(() => reject(new HostUnavailable(`the host did not start in time\n${errors}`)), readyTimeoutMs);
      let buffered = "";
      let announced = false;
      child.stdout?.on("data", (chunk: Buffer) => {
        const text = chunk.toString();
        if (announced) {
          link.receive(text);
          return;
        }
        buffered += text;
        const end = buffered.indexOf("\n");
        const line = end === -1 ? "" : buffered.slice(0, end);
        if (line.startsWith("{")) {
          announced = true;
          clearTimeout(timer);
          resolve(JSON.parse(line));
          link.receive(buffered.slice(end + 1));
        }
      });
      child.on("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(
          error.code === "ENOENT"
            ? new HostUnavailable(`"${command}" was not found. Install it: curl -fsSL https://raw.githubusercontent.com/Plural-Organization/Plural/main/install.sh | sh`)
            : error,
        );
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new HostUnavailable(`the host exited with code ${code}\n${errors.trim()}`));
      });
    },
  );
  child.removeAllListeners("exit");
  return {
    room: ready.room,
    guestLink: ready.guest_link,
    hostLink: ready.host_link,
    importUrl: ready.import_url ?? null,
    notes: ready.notes ?? [],
    version: ready.version,
    control: link,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
        child.once("exit", () => {
          clearTimeout(kill);
          resolve();
        });
        child.stdin?.end();
        child.kill("SIGTERM");
      }),
  };
}
