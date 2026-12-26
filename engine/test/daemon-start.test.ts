import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonAnswers, ensureDaemon, forgetFailedStarts, forwardStarting, replaceStaleDaemon, sendStarting } from "../src/daemon-start";

// These stand a Unix socket in for the daemon, or check file modes: Windows has a door file, with its own tests.
const ON_WINDOWS = process.platform === "win32";

// A stand-in for `plural daemon`: it answers /v1/status on the socket it is told, and writes down
// how it was called. A socket path is short (104 bytes on a Mac), so the folder is right under the temporary one.
const FAKE = `
const http = require("node:http");
const fs = require("node:fs");
fs.appendFileSync(process.env.FAKE_ARGS, JSON.stringify(process.argv.slice(2)) + "\\n");
// The one before it is still ending: the first try finds it running and steps back.
if (process.env.FAKE_ENDING && !fs.existsSync(process.env.FAKE_ENDING)) { fs.writeFileSync(process.env.FAKE_ENDING, ""); process.exit(0); }
if (process.env.FAKE_FAIL) { console.error(process.env.FAKE_FAIL); process.exit(3); }
// A daemon that is up but could not make its socket: it says why and goes on, as the real one does.
if (process.env.FAKE_SILENT) {
  console.log("\\u001b[33mNo socket for apps on this computer: /x/.plural is open to other users: run chmod 700 on it\\u001b[0m");
  console.log("Ctrl+C stops it.");
  fs.writeFileSync(process.env.FAKE_PID, String(process.pid));
  setTimeout(() => process.exit(0), 20000);
} else {
const socket = process.argv[process.argv.indexOf("--socket") + 1];
http.createServer((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(req.url === "/v1/rooms" ? { rooms: JSON.parse(process.env.FAKE_ROOMS || "[]") } : { daemon: true, version: process.env.FAKE_VERSION || "0", linked: false })); })
  .listen(socket, () => fs.chmodSync(socket, 0o600));
setTimeout(() => process.exit(0), 20000);
}
`;

let folder = "";
let socket = "";
let script = "";
let args = "";
const pids: number[] = [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "pl-"));
  socket = join(folder, "daemon.sock");
  script = join(folder, "fake.js");
  args = join(folder, "args.jsonl");
  writeFileSync(script, FAKE);
  writeFileSync(args, "");
});

afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid);
    } catch {
      // Already gone.
    }
  }
  rmSync(folder, { recursive: true, force: true });
});

const run = (env: Record<string, string> = {}, extra = {}) =>
  ensureDaemon({
    socket,
    command: [process.execPath, script],
    log: join(folder, "daemon.log"),
    portTaken: async () => false,
    waitMs: 5000,
    spawn: ((command: string, argv: string[], options: Parameters<typeof spawn>[2]) => {
      const child = spawn(command, argv, { ...options, env: { ...process.env, FAKE_ARGS: args, ...env } });
      if (child.pid !== undefined) pids.push(child.pid);
      return child;
    }) as typeof spawn,
    ...extra,
  });

const calls = (): string[][] =>
  readFileSync(args, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);

describe.skipIf(ON_WINDOWS)("making sure the daemon is there", () => {
  test("it starts one when nothing answers, with the port and the socket it wants", async () => {
    expect(await daemonAnswers(socket)).toBe(false);
    expect(await run()).toBeNull();
    expect(await daemonAnswers(socket)).toBe(true);
    expect(calls()).toEqual([["daemon", "--port", "47831", "--socket", socket]]);
  });

  test("it starts nothing when one already answers", async () => {
    expect(await run()).toBeNull();
    expect(await run()).toBeNull();
    expect(calls()).toHaveLength(1);
  });

  test("it takes another port when an older daemon holds the usual one", async () => {
    expect(await run({}, { portTaken: async () => true })).toBeNull();
    const [argv] = calls();
    expect(argv![0]).toBe("daemon");
    expect(argv![2]).not.toBe("47831");
    expect(Number(argv![2])).toBeGreaterThan(0);
  });

  test("a socket a dead daemon left behind does not count as an answer", async () => {
    writeFileSync(socket, "", { mode: 0o600 });
    chmodSync(socket, 0o600);
    expect(await daemonAnswers(socket)).toBe(false);
  });

  test("one that steps back for a daemon that is just ending is tried again", async () => {
    expect(await run({ FAKE_ENDING: join(folder, "ending") })).toBeNull();
    expect(calls()).toHaveLength(2);
  });

  test("an engine that stops at once says what it said", async () => {
    const problem = await run({ FAKE_FAIL: "no such account" });
    expect(problem).toContain("did not start: no such account");
  });

  test("an engine that never answers is a problem after the wait", async () => {
    const problem = await run({}, { command: [process.execPath, "-e", "setTimeout(() => {}, 4000)"], waitMs: 400, spawn: undefined });
    expect(problem).toBe("Plural's engine did not start in time.");
  });

  test("an engine that is not installed is a problem, not a crash", async () => {
    const problem = await run({}, { command: ["/nonexistent/plural"], waitMs: 1000, spawn: undefined });
    expect(problem).toContain("stopped right after it started");
  });
});

describe.skipIf(ON_WINDOWS)("a daemon that is up but has no socket", () => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  test("is ended, and the problem says why the socket was not made", async () => {
    const pidFile = join(folder, "pid");
    const problem = await run({ FAKE_SILENT: "1", FAKE_PID: pidFile }, { waitMs: 800 });
    expect(problem).toContain("without a way for the app to reach it");
    expect(problem).toContain("open to other users: run chmod 700 on it");
    expect(problem).not.toContain("\u001b");
    const pid = Number(readFileSync(pidFile, "utf8"));
    // The app does not leave it behind for the next call to start another beside it.
    for (let tries = 0; tries < 40 && alive(pid); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(alive(pid)).toBe(false);
  });

  test("a reason an earlier daemon left in the log is not given for this one", async () => {
    writeFileSync(join(folder, "daemon.log"), "No socket for apps on this computer: /x/.plural is open to other users\n");
    const problem = await run({}, { command: [process.execPath, "-e", "setTimeout(() => {}, 4000)"], waitMs: 400, spawn: undefined });
    expect(problem).toBe("Plural's engine did not start in time.");
  });
});

describe.skipIf(ON_WINDOWS)("a call that arrives when no daemon is there", () => {
  const options = () => ({
    socket,
    command: [process.execPath, script],
    log: join(folder, "daemon.log"),
    portTaken: async () => false,
    waitMs: 5000,
    spawn: ((command: string, argv: string[], spawnOptions: Parameters<typeof spawn>[2]) => {
      const child = spawn(command, argv, { ...spawnOptions, env: { ...process.env, FAKE_ARGS: args } });
      if (child.pid !== undefined) pids.push(child.pid);
      return child;
    }) as typeof spawn,
  });

  test("starts the daemon and goes through", async () => {
    const reply = await forwardStarting({ method: "GET", path: "/v1/status" }, options());
    expect(reply).toEqual({ status: 200, body: { daemon: true, version: "0", linked: false } });
    expect(calls()).toHaveLength(1);
  });

  test("calls that arrive together start it once", async () => {
    const replies = await Promise.all([1, 2, 3, 4].map(() => forwardStarting({ method: "GET", path: "/v1/status" }, options())));
    expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200, 200]);
    expect(calls()).toHaveLength(1);
  });

  test("the main process's own call starts it too, and may name any route of the daemon", async () => {
    const reply = await sendStarting({ method: "GET", path: "/v1/status" }, options());
    expect(reply.status).toBe(200);
    expect(calls()).toHaveLength(1);
  });

  test("a call the page may not make starts nothing", async () => {
    const reply = await forwardStarting({ method: "POST", path: "/v1/folders", body: { path: "/" } }, options());
    expect(reply.status).toBe(0);
    expect(calls()).toHaveLength(0);
  });

  test("an engine that cannot start is said once, to every caller", async () => {
    const failing = { ...options(), spawn: undefined, command: [process.execPath, "-e", "console.error('boom'); process.exit(2)"] };
    const reply = await forwardStarting({ method: "GET", path: "/v1/status" }, failing);
    expect(reply.status).toBe(0);
    expect((reply.body as { error: { message: string } }).error.message).toContain("boom");
  });
});

describe.skipIf(ON_WINDOWS)("calls that keep coming while the daemon cannot start", () => {
  const failing = () => ({
    socket,
    command: [process.execPath, script],
    log: join(folder, "daemon.log"),
    portTaken: async () => false,
    waitMs: 3000,
    spawn: ((command: string, argv: string[], spawnOptions: Parameters<typeof spawn>[2]) => {
      const child = spawn(command, argv, { ...spawnOptions, env: { ...process.env, FAKE_ARGS: args, FAKE_FAIL: "no way" } });
      if (child.pid !== undefined) pids.push(child.pid);
      return child;
    }) as typeof spawn,
  });
  const ask = () => forwardStarting({ method: "GET", path: "/v1/status" }, failing());

  test("start the daemon once, not once for each call", async () => {
    forgetFailedStarts();
    const first = await ask();
    expect(calls()).toHaveLength(1);
    // A page asks again every few seconds: the same answer, and nothing started.
    for (let again = 0; again < 5; again++) {
      const reply = await ask();
      expect((reply.body as { error: { message: string } }).error.message).toBe((first.body as { error: { message: string } }).error.message);
    }
    expect(calls()).toHaveLength(1);
  });

  test("may start it again once the person has had a chance to fix it", async () => {
    forgetFailedStarts();
    await ask();
    forgetFailedStarts();
    await ask();
    expect(calls()).toHaveLength(2);
  });
});

describe.skipIf(ON_WINDOWS)("replacing a daemon that is older than the app's engine", () => {
  // The old daemon is a fake that answers with the version it is given; "ending" it kills what the fake started.
  const replace = async (version: string | null, rooms: string, confirm?: (rooms: number | null) => Promise<boolean>) => {
    if (version !== null) expect(await run({ FAKE_VERSION: version, FAKE_ROOMS: rooms })).toBeNull();
    const stopped: string[] = [];
    const result = await replaceStaleDaemon({
      expected: "0.4.0",
      socket,
      waitMs: 3000,
      ...(confirm === undefined ? {} : { confirm }),
      stop: async () => {
        stopped.push("stop");
        for (const pid of pids.splice(0)) process.kill(pid);
        await new Promise((resolve) => setTimeout(resolve, 200));
      },
    });
    return { result, stopped };
  };

  test("nothing running is left alone", async () => {
    expect(await replace(null, "[]")).toEqual({ result: "none", stopped: [] });
  });

  test("a daemon at the engine's version or newer is left alone", async () => {
    expect(await replace("0.4.0", "[]")).toEqual({ result: "current", stopped: [] });
    expect((await replace("0.5.2", "[]")).stopped).toEqual([]);
  });

  test("an older daemon with no rooms is ended without asking", async () => {
    let asked = false;
    const { result, stopped } = await replace("0.3.1", "[]", async () => ((asked = true), true));
    expect([result, stopped, asked]).toEqual(["replaced", ["stop"], false]);
    expect(await daemonAnswers(socket)).toBe(false);
  });

  test("an older daemon with rooms waits for a yes, and keeps running on a no", async () => {
    let seen: number | null = -1;
    const no = await replace("0.3.1", '[{"room":"a"},{"room":"b"}]', async (rooms) => ((seen = rooms), false));
    expect([no.result, no.stopped, seen]).toEqual(["declined", [], 2]);
    expect(await daemonAnswers(socket)).toBe(true);
    const yes = await replaceStaleDaemon({ expected: "0.4.0", socket, waitMs: 3000, confirm: async () => true, stop: async () => void pids.splice(0).forEach((pid) => process.kill(pid)) });
    expect(yes).toBe("replaced");
  });

  test("an older daemon on the port alone is somebody else's, and is left alone", async () => {
    const other = Bun.serve({ port: 0, fetch: () => Response.json({ daemon: true, version: "0.3.1" }) });
    try {
      const touched: string[] = [];
      const options = { expected: "0.4.0", socket, port: other.port as number, waitMs: 3000, confirm: async () => (touched.push("asked"), true), stop: async () => void touched.push("stopped") };
      expect(await replaceStaleDaemon(options)).toBe("none");
      expect(touched).toEqual([]);
    } finally {
      await other.stop(true);
    }
  });

  test("a call made meanwhile waits, instead of reaching the daemon that is about to end", async () => {
    expect(await run({ FAKE_VERSION: "0.3.1", FAKE_ROOMS: '[{"room":"a"}]' })).toBeNull();
    let answer = (_yes: boolean): void => undefined;
    const replaced = replaceStaleDaemon({ expected: "0.4.0", socket, confirm: () => new Promise((resolve) => (answer = resolve)) });
    let replied = false;
    const call = sendStarting({ method: "GET", path: "/v1/status" }, { socket }).then((reply) => ((replied = true), reply));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(replied).toBe(false);
    answer(false);
    expect(await replaced).toBe("declined");
    expect((await call).status).toBe(200);
  });
});
