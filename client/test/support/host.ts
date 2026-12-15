import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export interface RunningHost {
  guestLink: string;
  hostLink: string;
  stop: () => Promise<void>;
}

const ROOT = resolve(import.meta.dirname, "../../..");

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (typeof address === "object" && address ? resolvePort(address.port) : reject(new Error("no port"))));
    });
  });
}

// Every process this file starts, so that none outlives the test run, whatever failed.
const children = new Set<ChildProcess>();
process.once("exit", () => {
  for (const child of children) {
    signalGroup(child, "SIGKILL");
  }
});

function launch(args: string[], env: NodeJS.ProcessEnv, stdin: "ignore" | "pipe"): ChildProcess {
  // `uv run` starts Python as its own child, so the pair gets a process group of its own
  // and is signalled together; killing only uv would orphan the host.
  const child = spawn("uv", ["run", "--no-sync", ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: [stdin, "pipe", "pipe"],
    detached: true,
  });
  children.add(child);
  child.once("exit", () => children.delete(child));
  return child;
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid === undefined) return;
    if (process.platform === "win32") {
      // No process groups to signal on Windows: its own tool ends the tree, by force either way.
      spawnSync(join(process.env["SYSTEMROOT"] ?? "C:\\Windows", "System32", "taskkill.exe"), ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
      return;
    }
    process.kill(-child.pid, signal);
  } catch {
    // the group is already gone
  }
}

/** SIGTERM the whole group, and SIGKILL it if it has not gone within `graceMs`. */
function terminate(child: ChildProcess, graceMs = 5_000): Promise<void> {
  return new Promise<void>((done) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      signalGroup(child, "SIGKILL");
      done();
      return;
    }
    const escalate = setTimeout(() => signalGroup(child, "SIGKILL"), graceMs);
    child.once("exit", () => {
      clearTimeout(escalate);
      signalGroup(child, "SIGKILL");
      done();
    });
    signalGroup(child, "SIGTERM");
  });
}

export interface RunningRelay {
  port: number;
  url: string;
  stop: () => Promise<void>;
}

export async function startRelay(port?: number): Promise<RunningRelay> {
  const chosen = port ?? (await freePort());
  const child = launch(["plural", "relay", "--port", String(chosen)], { PORT: "", PLURAL_RELAY_BIND: "" }, "ignore");
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`relay exited with ${child.exitCode}: ${output}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${chosen}/healthz`);
      if (response.ok) {
        break;
      }
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      await terminate(child, 0);
      throw new Error(`relay did not start: ${output}`);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  return {
    port: chosen,
    url: `ws://127.0.0.1:${chosen}`,
    stop: () => terminate(child),
  };
}

export interface SharedHubRoom {
  hub: string;
  channel: string;
  room: string;
  stop: () => Promise<void>;
}

/** The fake hub and a real host sharing a room on it through `relayUrl` (tests/e2e/hub_room.py). */
export async function startSharedRoom(relayUrl: string): Promise<SharedHubRoom> {
  const child = launch(["python", "-m", "tests.e2e.hub_room", relayUrl], { PLURAL_PROVIDER: "fake" }, "pipe");
  let output = "";
  const ready = await new Promise<{ hub: string; channel: string; room: string }>((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error(`the shared room did not start: ${output}`)), 60_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const line = output
        .split("\n")
        .slice(0, -1)
        .find((candidate) => candidate.startsWith('{"hub"'));
      if (line) {
        clearTimeout(timer);
        resolveReady(JSON.parse(line));
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.once("exit", (code) => reject(new Error(`the shared room exited with ${code}: ${output}`)));
  }).catch(async (error: unknown) => {
    await terminate(child, 0);
    throw error;
  });
  return {
    ...ready,
    stop: async () => {
      // Closing stdin lets it remove its folder; the group is signalled only if it stays.
      const left = new Promise<boolean>((done) => child.once("exit", () => done(true)));
      child.stdin?.end();
      const patience = new Promise<boolean>((done) => setTimeout(() => done(false), 5_000).unref());
      if (child.exitCode === null && !(await Promise.race([left, patience]))) {
        await terminate(child);
      }
    },
  };
}

export async function startHost(
  mode: "open" | "review" = "open",
  relayUrl?: string,
  admission: "open" | "approve" = "open",
): Promise<RunningHost> {
  const directory = mkdtempSync(join(tmpdir(), "plural-ts-"));
  const workspace = join(directory, "ws");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "notes.txt"), "alpha\nbeta\n");
  const port = await freePort();
  const child = launch(
    [
      "plural",
      "host",
      "--json",
      "--workspace",
      workspace,
      "--port",
      String(port),
      "--prompts",
      mode,
      "--admission",
      admission,
      ...(relayUrl ? ["--relay", relayUrl] : ["--local"]),
    ],
    { PLURAL_DATA_DIR: join(directory, "data"), PLURAL_PROVIDER: "fake" },
    "pipe",
  );
  let output = "";
  const ready = await new Promise<{ guest_link: string; host_link: string }>((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error(`host did not start: ${output}`)), 60_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      // Only a line that has its newline is complete; a chunk can end mid-JSON.
      const line = output
        .split("\n")
        .slice(0, -1)
        .find((candidate) => candidate.startsWith("{"));
      if (line) {
        clearTimeout(timer);
        resolveReady(JSON.parse(line));
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once("exit", (code) => reject(new Error(`host exited with ${code}: ${output}`)));
  }).catch(async (error: unknown) => {
    await terminate(child, 0);
    throw error;
  });
  return {
    guestLink: ready.guest_link,
    hostLink: ready.host_link,
    stop: async () => {
      await terminate(child);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
