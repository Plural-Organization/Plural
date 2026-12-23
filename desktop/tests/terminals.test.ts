// The terminals of the app's sessions: what the page gets, what a slow page does to a program, and what ends them.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { roomChange } from "../electron/rooms.ts";
import { AWAY_MS, frontGroup, HIGH_WATER, IN_ALL, KEPT, PER_ROOM, personShell, shellEnvironment, shellName, Terminals, type Pty, type Shell, type TerminalEvent } from "../electron/terminals.ts";

class FakePty implements Pty {
  readonly pid = 1;
  process = "-zsh";
  written: string[] = [];
  sizes: [number, number][] = [];
  killed: (string | undefined)[] = [];
  paused = false;
  data: (text: string) => void = () => undefined;
  exit: (event: { exitCode: number; signal?: number }) => void = () => undefined;
  write(data: string) {
    this.written.push(data);
  }
  resize(cols: number, rows: number) {
    this.sizes.push([cols, rows]);
  }
  kill(signal?: string) {
    this.killed.push(signal);
  }
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }
  onData(listener: (text: string) => void) {
    this.data = listener;
  }
  onExit(listener: (event: { exitCode: number; signal?: number }) => void) {
    this.exit = listener;
  }
}

function setup(t: TestContext, folder: (room: string) => Promise<string> = async () => tmpdir()) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const ptys: FakePty[] = [];
  const sent: TerminalEvent[] = [];
  const front = { group: 1 as number | null };
  const terminals = new Terminals({
    spawn: () => {
      const pty = new FakePty();
      ptys.push(pty);
      return pty;
    },
    front: async () => front.group,
    shell: (): Shell => ({ file: "/bin/zsh", args: ["-l"] }),
    folder,
    send: (event) => sent.push(event),
  });
  const open = async (room = "r_1") => {
    const opened = await terminals.open(room, 80, 24);
    assert.ok(opened.ok);
    terminals.attach(opened.terminal.id);
    return { id: opened.terminal.id, pty: ptys.at(-1)! };
  };
  const text = () => sent.map((event) => (event.type === "data" ? event.text : "")).join("");
  return { terminals, ptys, sent, front, open, text, tick: (ms: number) => t.mock.timers.tick(ms) };
}

test("a key's echo goes at once, and a burst goes together", async (t) => {
  const { open, sent, text, tick } = setup(t);
  const { pty } = await open();
  pty.data("a");
  assert.equal(sent.length, 1);
  for (let i = 0; i < 100; i++) pty.data("x");
  assert.equal(sent.length, 1);
  tick(12);
  assert.equal(sent.length, 2);
  assert.equal(text(), `a${"x".repeat(100)}`);
});

test("a page that does not keep up stops the program, and drawing lets it go on", async (t) => {
  const { terminals, open, sent } = setup(t);
  const { id, pty } = await open();
  for (let i = 0; i < 5; i++) pty.data("y".repeat(HIGH_WATER / 4));
  assert.equal(pty.paused, true);
  for (const event of [...sent]) if (event.type === "data") terminals.seen(id, event.text.length);
  assert.equal(pty.paused, false);
  terminals.seen(id, Number.NaN);
  terminals.seen(id, -5);
  assert.equal(pty.paused, false);
});

test("nothing is sent of a terminal that is not shown, and it runs on", async (t) => {
  const { terminals, open, sent, tick } = setup(t);
  const { id, pty } = await open();
  pty.data("one");
  const got = sent.length;
  pty.data("two");
  terminals.detach(id);
  for (let i = 0; i < 10; i++) pty.data("z".repeat(HIGH_WATER));
  tick(1000);
  assert.equal(sent.filter((event) => event.type === "data").length, got);
  assert.equal(pty.paused, false);
  // The page has "one" (3 characters) and learns from `end` how much of the text it missed.
  const back = terminals.attach(id)!;
  assert.equal(back.end, 6 + 10 * HIGH_WATER);
  assert.ok(back.text.length <= KEPT);
});

test("what is kept is bounded, whole when short, and begins at a line when cut", async (t) => {
  const { terminals, open } = setup(t);
  const { id, pty } = await open();
  pty.data("hello");
  assert.equal(terminals.attach(id)!.text, "hello");
  const line = `${"0123456789".repeat(10)}\n`;
  for (let i = 0; i < 20_000; i++) pty.data(line);
  const kept = terminals.attach(id)!.text;
  assert.ok(kept.length <= KEPT && kept.length > KEPT - 200);
  assert.ok(kept.startsWith("0123"));
});

test("a page that comes back to a full-screen program gets the screen it set up, however long ago", async (t) => {
  const { terminals, open } = setup(t);
  const { id, pty } = await open();
  // One code is cut between two reads, one switches two at once, and one is taken back.
  pty.data("\x1b[?1049h\x1b[?2004h\x1b[?10");
  pty.data("06;1002h\x1b[?25l\x1b[?2004l");
  const frame = `${"0123456789".repeat(10)}\n`;
  for (let i = 0; i < 4_500; i++) pty.data(frame);
  // Still kept, but before the part a page gets; then no longer kept at all.
  const modes = "\x1b[?1049h\x1b[?2004l\x1b[?1006h\x1b[?1002h\x1b[?25l0123";
  assert.ok(terminals.attach(id)!.text.startsWith(modes));
  terminals.detach(id);
  for (let i = 0; i < 20_000; i++) pty.data(frame);
  assert.ok(terminals.attach(id)!.text.startsWith(modes));
  pty.data("\x1b[?1049l");
  for (let i = 0; i < 20_000; i++) pty.data(frame);
  assert.ok(terminals.attach(id)!.text.startsWith("\x1b[?1049l"));
});

test("an attach carries what waited to be sent, once", async (t) => {
  const { terminals, open, text, tick } = setup(t);
  const { id, pty } = await open();
  pty.data("a");
  pty.data("b");
  assert.equal(terminals.attach(id)!.text, "ab");
  tick(100);
  assert.equal(text(), "a");
});

test("only a size a terminal can have reaches the program", async (t) => {
  const { terminals, open } = setup(t);
  const { id, pty } = await open();
  for (const [cols, rows] of [[0, 0], [1, 24], [80.5, 24], [Number.NaN, 24], ["80", 24], [1e9, 24], [80, 24]] as const) terminals.resize(id, cols, rows);
  assert.deepEqual(pty.sizes, []);
  terminals.resize(id, 100, 30);
  terminals.resize(id, 100, 30);
  assert.deepEqual(pty.sizes, [[100, 30]]);
});

test("a folder that is gone, a file, or a session not hosted here opens no shell", async (t) => {
  const gone = mkdtempSync(join(tmpdir(), "plural-term-"));
  rmSync(gone, { recursive: true });
  const { terminals, ptys } = setup(t, async (room) => {
    if (room === "moved") return gone;
    if (room === "file") return process.execPath;
    throw new Error("no such room");
  });
  assert.deepEqual(await terminals.open("moved", 80, 24), { ok: false, problem: "folder", detail: gone });
  assert.deepEqual(await terminals.open("file", 80, 24), { ok: false, problem: "folder", detail: process.execPath });
  assert.deepEqual(await terminals.open("someone-else", 80, 24), { ok: false, problem: "folder", detail: "" });
  assert.equal(ptys.length, 0);
});

test("a shell that does not start says why", async () => {
  const terminals = new Terminals({
    spawn: () => {
      throw new Error("posix_spawnp failed.");
    },
    front: async () => null,
    shell: () => ({ file: "/nope", args: [] }),
    folder: async () => tmpdir(),
    send: () => undefined,
  });
  assert.deepEqual(await terminals.open("r", 80, 24), { ok: false, problem: "failed", detail: "posix_spawnp failed." });
  assert.deepEqual(terminals.list("r"), []);
});

test("a session and the app have a most, also when all are asked for at once", async (t) => {
  const { terminals } = setup(t);
  const one = await Promise.all(Array.from({ length: PER_ROOM + 3 }, () => terminals.open("r_1", 80, 24)));
  assert.equal(one.filter((item) => item.ok).length, PER_ROOM);
  assert.equal(terminals.list("r_1").length, PER_ROOM);
  const all = await Promise.all(Array.from({ length: IN_ALL }, (_, i) => terminals.open(`r_${2 + (i % 10)}`, 80, 24)));
  assert.equal(all.filter((item) => item.ok).length, IN_ALL - PER_ROOM);
});

test("a shell that ended stays with its code and takes no keys", async (t) => {
  const { terminals, open, sent } = setup(t);
  const { id, pty } = await open();
  pty.data("bye");
  pty.data("!");
  pty.exit({ exitCode: 3 });
  assert.deepEqual(sent.slice(-2).map((event) => event.type), ["data", "exit"]);
  assert.equal(terminals.list("r_1")[0]!.exit, 3);
  terminals.write(id, "x");
  terminals.resize(id, 90, 30);
  assert.deepEqual([pty.written, pty.sizes], [[], []]);
  terminals.close(id);
  assert.deepEqual([terminals.list("r_1"), pty.killed], [[], []]);
});

test("closing hangs up the shell, then ends one that stays, also when it was held back", async (t) => {
  const { terminals, open, tick, sent } = setup(t);
  const { id, pty } = await open();
  pty.data("y".repeat(HIGH_WATER * 2));
  assert.equal(pty.paused, true);
  const before = sent.length;
  terminals.close(id);
  assert.equal(pty.paused, false);
  pty.data("late");
  tick(2000);
  assert.deepEqual(pty.killed, [undefined, "SIGKILL"]);
  assert.equal(sent.length, before);
  terminals.close(id);
  terminals.write(id, "x");
  assert.equal(terminals.attach(id), null);
});

test("a tab is named after the program in front, and what runs is known before quitting", { skip: process.platform === "win32" }, async (t) => {
  const { terminals, open, sent, front, tick } = setup(t);
  const { id, pty } = await open();
  pty.process = "/usr/local/bin/node";
  pty.data("$ npm run dev\r\n");
  tick(250);
  assert.deepEqual(sent.at(-1), { type: "title", id, title: "node", busy: true });
  assert.deepEqual(terminals.busy(), ["node"]);
  pty.process = "-zsh";
  pty.data("$ ");
  tick(250);
  await Promise.resolve();
  assert.deepEqual(sent.at(-1), { type: "title", id, title: "zsh", busy: false });
  assert.deepEqual(terminals.busy(), []);
  // A script of the same shell has its name, and a group of its own.
  front.group = 7;
  pty.data("$ ./deploy.sh\r\n");
  tick(250);
  await Promise.resolve();
  assert.deepEqual(sent.at(-1), { type: "title", id, title: "zsh", busy: true });
  assert.deepEqual(terminals.busy(), ["zsh"]);
  front.group = null;
  pty.data("$ ");
  tick(250);
  await Promise.resolve();
  assert.deepEqual(terminals.busy(), []);
});

test("terminals end with their session, and wait for one that is started again", async (t) => {
  const { terminals, open, tick } = setup(t);
  const first = await open("r_1");
  const other = await open("r_2");
  terminals.follow({ kind: "stopped", room: "r_1" });
  tick(AWAY_MS - 1);
  terminals.follow({ kind: "started", room: "r_1" });
  tick(AWAY_MS * 2);
  assert.deepEqual(first.pty.killed, []);
  // Handed to another computer: this one just does not list it any more.
  terminals.follow({ kind: "running", rooms: ["r_2"] });
  terminals.follow({ kind: "running", rooms: ["r_2"] });
  tick(AWAY_MS);
  assert.deepEqual(first.pty.killed, [undefined]);
  terminals.follow({ kind: "deleted", room: "r_2" });
  assert.deepEqual(other.pty.killed, [undefined]);
});

test("a session deleted while its terminal opens leaves no shell behind", async (t) => {
  let found: (path: string) => void = () => undefined;
  const { terminals, ptys } = setup(t, () => new Promise((resolve) => (found = resolve)));
  const opening = terminals.open("r_1", 80, 24);
  terminals.follow({ kind: "deleted", room: "r_1" });
  found(tmpdir());
  assert.deepEqual(await opening, { ok: false, problem: "closed", detail: "" });
  assert.equal(ptys.length, 0);
});

test("what a call to the engine says about rooms", () => {
  assert.deepEqual(roomChange({ method: "POST", path: "/v1/sessions/r_1/resume" }, { status: 200, body: { room: "r_1" } }), { kind: "started", room: "r_1" });
  assert.deepEqual(roomChange({ method: "DELETE", path: "/v1/rooms/r%5F1" }, { status: 204, body: undefined }), { kind: "stopped", room: "r_1" });
  assert.deepEqual(roomChange({ method: "DELETE", path: "/v1/sessions/r_1" }, { status: 204, body: undefined }), { kind: "deleted", room: "r_1" });
  assert.deepEqual(roomChange({ method: "DELETE", path: "/v1/sessions/r_1/worktree" }, { status: 204, body: undefined }), { kind: "deleted", room: "r_1" });
  assert.equal(roomChange({ method: "POST", path: "/v1/sessions/r_1/worktree" }, { status: 200, body: { merged: 1, base: "main" } }), null);
  assert.deepEqual(roomChange({ method: "GET", path: "/v1/rooms" }, { status: 200, body: { rooms: [{ room: "r_1" }] } }), { kind: "running", rooms: ["r_1"] });
  // An engine that does not answer says nothing about its rooms.
  assert.equal(roomChange({ method: "GET", path: "/v1/rooms" }, { status: 0, body: { error: {} } }), null);
  assert.equal(roomChange({ method: "DELETE", path: "/v1/rooms/r_1" }, { status: 409, body: {} }), null);
});

test("the shell is the person's own, and one that is there", () => {
  const has = (...paths: string[]) => (path: string) => paths.includes(path);
  assert.deepEqual(personShell("darwin", { SHELL: "/bin/bash" }, "/opt/fish", has("/opt/fish", "/bin/bash")), { file: "/opt/fish", args: ["-l"] });
  assert.deepEqual(personShell("darwin", { SHELL: "/gone/fish" }, null, has("/bin/zsh")), { file: "/bin/zsh", args: ["-l"] });
  assert.deepEqual(personShell("linux", { SHELL: "bash" }, null, has("bash")), { file: "/bin/sh", args: [] });
  assert.deepEqual(personShell("win32", {}, null, has("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")), { file: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", args: ["-NoLogo"] });
  assert.deepEqual(personShell("win32", { COMSPEC: "D:\\cmd.exe" }, null, has()), { file: "D:\\cmd.exe", args: [] });
  assert.deepEqual(["-zsh", "/bin/zsh", "C:\\x\\pwsh.exe"].map(shellName), ["zsh", "zsh", "pwsh"]);
});

test("the shell gets the person's environment without the app's own", () => {
  const env = shellEnvironment({ HOME: "/Users/a", PATH: "/bin", ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "-r x", PLURAL_GUI_DEV_URL: "x", TMUX: "x", EMPTY: undefined, LANG: "" }, "1.0", "ru_RU");
  assert.deepEqual(env, { HOME: "/Users/a", PATH: "/bin", LANG: "ru_RU.UTF-8", TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Plural", TERM_PROGRAM_VERSION: "1.0" });
  assert.equal(shellEnvironment({ LC_ALL: "C" }, "1", "en_US")["LANG"], undefined);
});

// The real thing: a real shell, its size, letters of three bytes cut across reads, and the end of what it started.
test("a real shell runs in the folder, and nothing it started is left", { skip: process.platform === "win32" }, async (t) => {
  const require = createRequire(import.meta.url);
  // The package ships its helper without the right to run; the app's build sets it on its own copy.
  const helper = join(dirname(require.resolve("node-pty/package.json")), "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
  if (existsSync(helper)) chmodSync(helper, 0o755);
  const pty = require("node-pty") as { spawn(file: string, args: string[], options: object): Pty };
  const folder = mkdtempSync(join(tmpdir(), "plural-term-"));
  let out = "";
  const terminals = new Terminals({
    spawn: (shell, at) => pty.spawn(shell.file, shell.args, { ...at, env: { PATH: process.env["PATH"], LANG: "en_US.UTF-8", TERM: "xterm-256color" } }),
    front: frontGroup,
    // Named, not /bin/sh: that is dash on Ubuntu, and dash leaves its background jobs running on a hang-up.
    shell: () => ({ file: "/bin/bash", args: [] }),
    folder: async () => folder,
    send: (event) => {
      if (event.type !== "data") return;
      out += event.text;
      terminals.seen(event.id, event.text.length);
    },
  });
  t.after(() => terminals.closeAll());
  const until = async (found: () => boolean) => {
    for (let i = 0; i < 200 && !found(); i++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(found(), out.slice(-300));
  };
  const opened = await terminals.open("r", 91, 33);
  assert.ok(opened.ok);
  const { id } = opened.terminal;
  terminals.attach(id);
  terminals.write(id, "pwd; stty size; sleep 300 & echo pid=$!=; i=0; while [ $i -lt 3000 ]; do printf 'я世'; i=$((i+1)); done; echo do''ne.\r");
  await until(() => /done\.\r/.test(out));
  assert.ok(out.includes(folder) && out.includes("33 91"), out.slice(0, 300));
  assert.equal(out.match(/я世/g)!.length >= 3000 && !out.includes("\ufffd"), true);
  // A script under the shell's own name counts as running, and the shell that waits does not.
  await until(() => terminals.busy().length === 0);
  terminals.write(id, "/bin/bash -c 'echo be''gun; read x; echo o''ver'\r");
  await until(() => /begun/.test(out) && terminals.busy()[0] === "bash");
  terminals.write(id, "x\r");
  await until(() => /over/.test(out) && terminals.busy().length === 0);
  const child = Number(/pid=(\d+)=/.exec(out)![1]);
  // The folder goes while the shell is in it: the shell stays, and a new one says so.
  rmSync(folder, { recursive: true });
  terminals.write(id, "echo still here\r");
  await until(() => /[\r\n]still here/.test(out));
  assert.equal((await terminals.open("r", 80, 24)).ok, false);
  terminals.closeAll();
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  await until(() => !alive(child));
});
