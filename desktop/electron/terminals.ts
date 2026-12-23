// The terminals of the sessions this computer hosts (ADR 0043). A terminal is this person's own shell in the
// session's folder: it lives in the main process, and only the app's own page is ever shown what is in it. Nothing
// here knows of the relay, the room or its people, so there is no message a guest could send to reach one.
//
// The page may come and go (a reload, a closed window) and the shells go on: each keeps the end of what it wrote,
// and a page that attaches gets that first. A page that cannot keep up slows the program down, not the app.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import type { RoomChange } from "./rooms";

export interface Pty {
  readonly pid: number;
  /** The program in front: the shell itself while it waits for a command. */
  readonly process: string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  pause(): void;
  resume(): void;
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (event: { exitCode: number; signal?: number | undefined }) => void): unknown;
}

export interface Shell {
  file: string;
  args: string[];
}

export type Spawn = (shell: Shell, options: { cwd: string; cols: number; rows: number }) => Pty;

/** One terminal as the page lists it. */
export interface TerminalInfo {
  id: string;
  title: string;
  /** A program runs in it, other than the shell. */
  busy: boolean;
  exit: number | null;
}

export type TerminalEvent =
  /** `end` counts every character the terminal ever wrote, up to the end of this text. */
  | { type: "data"; id: string; text: string; end: number }
  | { type: "title"; id: string; title: string; busy: boolean }
  | { type: "exit"; id: string; code: number }
  /** It is gone, with its session. */
  | { type: "closed"; id: string };

/** Why a terminal did not open; the page says it in the person's language. */
export type OpenResult = { ok: true; terminal: TerminalInfo } | { ok: false; problem: "folder" | "limit" | "closed" | "failed"; detail: string };

export const PER_ROOM = 8;
export const IN_ALL = 32;
/** What is kept of a terminal for a page that attaches later. */
export const KEPT = 400_000;
/** The program waits once the page has this much it has not drawn yet, and goes on below the low mark. */
export const HIGH_WATER = 200_000;
export const LOW_WATER = 40_000;
export const MAX_WRITE = 4_000_000;
const FRAME_MS = 12;
const FLUSH_AT = 64_000;
const TITLE_MS = 250;
const KILL_MS = 2_000;
/** A session that is moved to a channel or started again is away for a moment: its terminals wait this long for it. */
export const AWAY_MS = 20_000;

interface Terminal {
  id: string;
  room: string;
  pty: Pty;
  shell: string;
  cols: number;
  rows: number;
  title: string;
  busy: boolean;
  exit: number | null;
  kept: string[];
  keptSize: number;
  /** What the text that is no longer kept switched on or off, and the end of it when that is a half-read code. */
  modes: Map<string, string>;
  half: string;
  /** Characters written in all; characters the page has been sent and has not drawn. */
  end: number;
  unseen: number;
  attached: boolean;
  paused: boolean;
  pending: string[];
  pendingSize: number;
  flushedAt: number;
  flush: ReturnType<typeof setTimeout> | null;
  check: ReturnType<typeof setTimeout> | null;
}

/** A size a terminal can have, or null: a hidden page measures nothing, and a program must not hear of it. */
function size(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= 1000 ? value : null;
}

/** What the terminals need of the app around them. */
export interface TerminalHost {
  spawn: Spawn;
  /** The group of the programs in front in the terminal of this shell; null when it cannot be told. */
  front: (pid: number) => Promise<number | null>;
  shell: () => Shell;
  /** The folder a session of this computer works in; throws when there is none. */
  folder: (room: string) => Promise<string>;
  send: (event: TerminalEvent) => void;
}

export class Terminals {
  private readonly all = new Map<string, Terminal>();
  private readonly ended = new Map<string, number>();
  private readonly away = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly opening = new Map<string, number>();
  private next = 1;

  private readonly host: TerminalHost;

  constructor(host: TerminalHost) {
    this.host = host;
  }

  list(room: string): TerminalInfo[] {
    return [...this.all.values()].filter((item) => item.room === room).map(info);
  }

  /** What runs in terminals now, for the question before the app quits. */
  busy(): string[] {
    for (const item of this.all.values()) this.look(item);
    return [...this.all.values()].filter((item) => item.busy && item.exit === null).map((item) => item.title);
  }

  async open(room: string, cols: unknown, rows: unknown): Promise<OpenResult> {
    const waiting = this.opening.get(room) ?? 0;
    const inAll = this.all.size + [...this.opening.values()].reduce((sum, count) => sum + count, 0);
    if (this.list(room).length + waiting >= PER_ROOM || inAll >= IN_ALL) return { ok: false, problem: "limit", detail: String(PER_ROOM) };
    const before = this.ended.get(room) ?? 0;
    this.opening.set(room, waiting + 1);
    let cwd = "";
    try {
      cwd = await this.host.folder(room);
      if (!statSync(cwd).isDirectory()) return { ok: false, problem: "folder", detail: cwd };
    } catch {
      return { ok: false, problem: "folder", detail: cwd };
    } finally {
      const left = (this.opening.get(room) ?? 1) - 1;
      if (left > 0) this.opening.set(room, left);
      else this.opening.delete(room);
    }
    // The session ended while its folder was looked up: a shell started now would have nobody to close it.
    if ((this.ended.get(room) ?? 0) !== before) return { ok: false, problem: "closed", detail: "" };
    const shell = this.host.shell();
    const at = { cols: size(cols) ?? 80, rows: size(rows) ?? 24 };
    let pty: Pty;
    try {
      pty = this.host.spawn(shell, { cwd, ...at });
    } catch (error) {
      return { ok: false, problem: "failed", detail: error instanceof Error ? error.message : String(error) };
    }
    const name = shellName(shell.file);
    const terminal: Terminal = {
      id: `t${this.next++}`,
      room,
      pty,
      shell: name,
      ...at,
      title: name,
      busy: false,
      exit: null,
      kept: [],
      keptSize: 0,
      modes: new Map(),
      half: "",
      end: 0,
      unseen: 0,
      attached: false,
      paused: false,
      pending: [],
      pendingSize: 0,
      flushedAt: 0,
      flush: null,
      check: null,
    };
    this.all.set(terminal.id, terminal);
    pty.onData((text) => this.wrote(terminal, text));
    pty.onExit(({ exitCode, signal }) => this.exited(terminal, exitCode !== 0 ? exitCode : signal ? 128 + signal : 0));
    return { ok: true, terminal: info(terminal) };
  }

  /** What the terminal shows so far; from now on the page gets the rest as it comes. Null for one that is gone. */
  attach(id: string): { text: string; end: number; busy: boolean } | null {
    const terminal = this.all.get(id);
    if (terminal === undefined) return null;
    // What waited to be sent is in the text that is kept, so it is not sent twice.
    this.unsent(terminal);
    terminal.attached = true;
    terminal.unseen = 0;
    this.pace(terminal);
    return { text: this.keptText(terminal), end: terminal.end, busy: terminal.busy };
  }

  /** The page does not show it now: the program goes on, and the page asks again for what it missed. */
  detach(id: string): void {
    const terminal = this.all.get(id);
    if (terminal === undefined) return;
    this.unsent(terminal);
    terminal.attached = false;
    terminal.unseen = 0;
    this.pace(terminal);
  }

  /** The page is gone, or starts over. */
  detachAll(): void {
    for (const id of this.all.keys()) this.detach(id);
  }

  write(id: string, data: unknown): void {
    const terminal = this.all.get(id);
    if (terminal === undefined || terminal.exit !== null || typeof data !== "string" || data.length > MAX_WRITE) return;
    terminal.pty.write(data);
  }

  resize(id: string, cols: unknown, rows: unknown): void {
    const terminal = this.all.get(id);
    const at = { cols: size(cols), rows: size(rows) };
    if (terminal === undefined || terminal.exit !== null || at.cols === null || at.rows === null) return;
    if (terminal.cols === at.cols && terminal.rows === at.rows) return;
    try {
      terminal.pty.resize(at.cols, at.rows);
      terminal.cols = at.cols;
      terminal.rows = at.rows;
    } catch {
      // It ended this very moment; its exit is on the way.
    }
  }

  /** The page has drawn this many characters more. */
  seen(id: string, count: unknown): void {
    const terminal = this.all.get(id);
    if (terminal === undefined || typeof count !== "number" || !(count > 0)) return;
    terminal.unseen = Math.max(0, terminal.unseen - count);
    this.pace(terminal);
  }

  close(id: string): void {
    const terminal = this.all.get(id);
    if (terminal === undefined) return;
    this.all.delete(id);
    this.unsent(terminal);
    if (terminal.check !== null) clearTimeout(terminal.check);
    if (terminal.exit !== null) return;
    // A program that waits for a page to read cannot end: let it write, nobody listens now.
    if (terminal.paused) terminal.pty.resume();
    end(terminal.pty);
    // A shell that will not go on a hang-up is ended for good.
    setTimeout(() => terminal.exit === null && end(terminal.pty, "SIGKILL"), KILL_MS).unref();
  }

  /** The terminals go where their session goes, whatever ended it: a stop, another computer that took over, a crash. */
  follow(change: RoomChange): void {
    if (change.kind === "running") {
      for (const room of new Set([...this.all.values()].map((item) => item.room))) {
        if (change.rooms.includes(room)) this.back(room);
        else this.leave(room);
      }
    } else if (change.kind === "deleted") this.closeRoom(change.room);
    else if (change.kind === "stopped") this.leave(change.room);
    else this.back(change.room);
  }

  private leave(room: string): void {
    if (this.away.has(room) || !this.has(room)) return;
    this.away.set(room, setTimeout(() => this.closeRoom(room), AWAY_MS));
  }

  private back(room: string): void {
    clearTimeout(this.away.get(room));
    this.away.delete(room);
  }

  private has(room: string): boolean {
    return this.opening.has(room) || [...this.all.values()].some((item) => item.room === room);
  }

  private closeRoom(room: string): void {
    this.back(room);
    this.ended.set(room, (this.ended.get(room) ?? 0) + 1);
    for (const item of this.all.values()) {
      if (item.room !== room) continue;
      this.close(item.id);
      this.host.send({ type: "closed", id: item.id });
    }
  }

  closeAll(): void {
    for (const room of new Set([...[...this.all.values()].map((item) => item.room), ...this.opening.keys()])) this.closeRoom(room);
  }

  private wrote(terminal: Terminal, text: string): void {
    if (!this.all.has(terminal.id)) return;
    terminal.end += text.length;
    terminal.kept.push(text);
    terminal.keptSize += text.length;
    while (terminal.keptSize > KEPT * 2 && terminal.kept.length > 1) {
      const gone = terminal.kept.shift()!;
      terminal.keptSize -= gone.length;
      terminal.half = switched(terminal.modes, terminal.half + gone);
    }
    if (terminal.attached) {
      terminal.pending.push(text);
      terminal.pendingSize += text.length;
      // What a key press answers goes at once; what follows it closely goes together, a frame at a time.
      const since = Date.now() - terminal.flushedAt;
      if (terminal.pendingSize >= FLUSH_AT || (terminal.flush === null && since >= FRAME_MS)) this.sendNow(terminal);
      else terminal.flush ??= setTimeout(() => this.sendNow(terminal), FRAME_MS);
      this.pace(terminal);
    }
    // The program in front changes only around output: its echo, its prompt. So nothing runs while nothing happens.
    terminal.check ??= setTimeout(() => {
      terminal.check = null;
      void this.look(terminal);
    }, TITLE_MS);
  }

  private sendNow(terminal: Terminal): void {
    const text = terminal.pending.join("");
    this.unsent(terminal);
    if (text === "") return;
    terminal.flushedAt = Date.now();
    terminal.unseen += text.length;
    this.host.send({ type: "data", id: terminal.id, text, end: terminal.end });
  }

  private unsent(terminal: Terminal): void {
    if (terminal.flush !== null) clearTimeout(terminal.flush);
    terminal.flush = null;
    terminal.pending = [];
    terminal.pendingSize = 0;
  }

  private pace(terminal: Terminal): void {
    if (terminal.exit !== null) return;
    if (!terminal.paused && terminal.unseen + terminal.pendingSize > HIGH_WATER) {
      terminal.paused = true;
      terminal.pty.pause();
    } else if (terminal.paused && terminal.unseen + terminal.pendingSize < LOW_WATER) {
      terminal.paused = false;
      terminal.pty.resume();
    }
  }

  private async look(terminal: Terminal): Promise<void> {
    // Windows tells no program in front: a title says what the shell is, and nothing counts as running.
    if (process.platform === "win32") return;
    if (terminal.exit !== null || !this.all.has(terminal.id)) return;
    let front: string;
    try {
      front = shellName(terminal.pty.process);
    } catch {
      return;
    }
    let busy = front !== "" && front !== terminal.shell;
    if (!busy) {
      // A script runs under its shell's name, which can be this one's: the group in front tells them apart.
      const group = await this.host.front(terminal.pty.pid);
      if (terminal.exit !== null || !this.all.has(terminal.id)) return;
      busy = group !== null && group !== terminal.pty.pid;
    }
    const title = busy ? front : terminal.shell;
    if (title === terminal.title && busy === terminal.busy) return;
    terminal.title = title;
    terminal.busy = busy;
    this.host.send({ type: "title", id: terminal.id, title, busy });
  }

  private exited(terminal: Terminal, code: number): void {
    terminal.exit = code;
    terminal.busy = false;
    if (terminal.check !== null) clearTimeout(terminal.check);
    terminal.check = null;
    if (!this.all.has(terminal.id)) return;
    this.sendNow(terminal);
    this.host.send({ type: "exit", id: terminal.id, code });
  }

  private keptText(terminal: Terminal): string {
    const text = terminal.kept.join("");
    terminal.kept = [text];
    terminal.keptSize = text.length;
    if (terminal.end === text.length && text.length <= KEPT) return text;
    // The start is gone: begin at a whole line, not in the middle of a colour.
    const cut = Math.max(0, text.length - KEPT);
    const start = text.indexOf("\n", cut) + 1 || cut;
    // A program sets the screen up once, as it starts: without that it would be drawn over the shell's lines.
    const modes = new Map(terminal.modes);
    switched(modes, terminal.half + text.slice(0, start));
    return [...modes].map(([mode, on]) => `\x1b[?${mode}${on}`).join("") + text.slice(start);
  }
}

/** Follows the terminal modes a text switches (another screen, a hidden cursor, the mouse); answers with a code its end cuts. */
function switched(modes: Map<string, string>, text: string): string {
  for (const [code, list, on] of text.matchAll(/\x1bc|\x1b\[\?([\d;]+)([hl])/g)) {
    if (code === "\x1bc") modes.clear();
    else for (const mode of list!.split(";")) modes.set(mode, on!);
  }
  return /\x1b(\[(\?[\d;]{0,32})?)?$/.exec(text)?.[0] ?? "";
}

function info({ id, title, busy, exit }: Terminal): TerminalInfo {
  return { id, title, busy, exit };
}

function end(pty: Pty, signal?: string): void {
  try {
    // Windows knows no signals: node-pty refuses one there.
    if (process.platform === "win32") pty.kill();
    else pty.kill(signal);
  } catch {
    // Gone already.
  }
}

/** What `TerminalHost.front` is on macOS and Linux. */
export function frontGroup(pid: number): Promise<number | null> {
  return new Promise((done) => {
    execFile("ps", ["-o", "tpgid=", "-p", String(pid)], { timeout: 2000 }, (error, out) => {
      const group = Number(out);
      done(error === null && group > 0 ? group : null);
    });
  });
}

/** "zsh" for "/bin/zsh", for a login shell's "-zsh" and for "zsh.exe". */
export function shellName(path: string): string {
  return basename(path.replaceAll("\\", "/")).replace(/^-/, "").replace(/\.exe$/i, "");
}

/** The person's own shell, as their terminal program would start it. */
export function personShell(platform: string, env: Record<string, string | undefined>, login: string | null, exists: (path: string) => boolean): Shell {
  if (platform === "win32") {
    const root = env["SystemRoot"] ?? "C:\\Windows";
    const found = [`${env["ProgramFiles"] ?? "C:\\Program Files"}\\PowerShell\\7\\pwsh.exe`, `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`].find(exists);
    return found !== undefined ? { file: found, args: ["-NoLogo"] } : { file: env["COMSPEC"] ?? `${root}\\System32\\cmd.exe`, args: [] };
  }
  const file = [login, env["SHELL"], "/bin/zsh", "/bin/bash"].find((path): path is string => typeof path === "string" && path.startsWith("/") && exists(path)) ?? "/bin/sh";
  // An app opened from the Dock has a bare PATH: on a Mac every terminal window is a login shell, which sets it.
  return { file, args: platform === "darwin" ? ["-l"] : [] };
}

// What the app itself runs with and a person's shell must not inherit: the app's own switches, the engine it picked,
// what an AppImage adds for its own libraries, and the traces of a terminal the app was started from.
const OURS = /^(ELECTRON_|CHROME_|PLURAL_GUI_|APPIMAGE$|APPDIR$|ARGV0$|OWD$|PLURAL_HOST_CMD$|NODE_OPTIONS$|TMUX|STY$|WINDOW$|WINDOWID$|TERMCAP$|COLUMNS$|LINES$|SHLVL$|TERM_SESSION_ID$|ITERM_)/;

/** The variables a terminal starts with. `locale` is the system's, as "ru_KZ", used only when none is set. */
export function shellEnvironment(env: Record<string, string | undefined>, version: string, locale: string | null): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) if (value !== undefined && !OURS.test(name)) clean[name] = value;
  // Without a UTF-8 locale a shell shows anything but plain English as question marks.
  if (locale !== null && !clean["LANG"] && !clean["LC_ALL"] && !clean["LC_CTYPE"]) clean["LANG"] = `${locale}.UTF-8`;
  return { ...clean, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Plural", TERM_PROGRAM_VERSION: version };
}

/** The system's locale if this Mac has it, else plain English; other systems set it themselves. */
export function macLocale(system: string, exists: (path: string) => boolean): string {
  const name = system.replace("-", "_");
  return /^[a-z]{2,3}_[A-Z]{2}$/.test(name) && exists(join("/usr/share/locale", `${name}.UTF-8`)) ? name : "en_US";
}
