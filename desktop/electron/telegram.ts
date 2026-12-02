// The Telegram bridge as the app runs it: `plural-host bridge telegram --json` in the background,
// its bot token kept encrypted by the system keychain, its owners and linked chats read from the
// bridge's own store so the window can show them.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { safeStorage } from "electron";
import { hostCommand } from "@plural/engine/host-process";

export interface TelegramStatus {
  state: "off" | "starting" | "on" | "error";
  hasToken: boolean;
  bot: string | null;
  pairing: string | null;
  owners: string[];
  chats: number;
  error: string | null;
}

const STORE = join(process.env["PLURAL_STATE_DIR"] ?? join(homedir(), ".plural"), "bridge", "telegram.json");

function stored(): { owners: string[]; chats: number; pairing: string | null } {
  try {
    const saved = JSON.parse(readFileSync(STORE, "utf8")) as { owners?: Record<string, string>; links?: Record<string, unknown>; pairing?: string | null };
    return { owners: Object.values(saved.owners ?? {}), chats: Object.keys(saved.links ?? {}).length, pairing: saved.pairing ?? null };
  } catch {
    return { owners: [], chats: 0, pairing: null };
  }
}

export class TelegramBridge {
  private child: ChildProcess | null = null;
  private status: TelegramStatus;
  private poll: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly tokenFile: string,
    private readonly onChange: (status: TelegramStatus) => void,
  ) {
    this.status = { state: "off", hasToken: existsSync(tokenFile), bot: null, pairing: null, error: null, ...this.fromStore() };
  }

  current(): TelegramStatus {
    return this.status;
  }

  /** Starts with the token given, or the one kept from last time. */
  async connect(token: string | null): Promise<TelegramStatus> {
    const value = token?.trim() || this.savedToken();
    if (!value) return this.set({ state: "error", error: "Paste the bot's token from @BotFather." });
    if (!/^\d+:[\w-]{30,}$/.test(value)) return this.set({ state: "error", error: "That does not look like a bot token. It reads like 123456789:AA…" });
    await this.disconnect();
    this.set({ state: "starting", error: null });
    const [command, ...prefix] = hostCommand();
    const child = spawn(command as string, [...prefix, "bridge", "telegram", "--json"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PLURAL_TELEGRAM_TOKEN: value, PYTHONUNBUFFERED: "1", NO_COLOR: "1" },
    });
    this.child = child;
    let errors = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      errors = (errors + chunk.toString()).slice(-4000);
    });
    return new Promise((resolve) => {
      let buffered = "";
      let settled = false;
      const settle = (status: TelegramStatus) => {
        if (!settled) {
          settled = true;
          resolve(status);
        }
      };
      child.stdout?.on("data", (chunk: Buffer) => {
        buffered += chunk.toString();
        for (;;) {
          const end = buffered.indexOf("\n");
          if (end === -1) break;
          const line = buffered.slice(0, end).trim();
          buffered = buffered.slice(end + 1);
          if (!line.startsWith("{")) continue;
          const parsed = JSON.parse(line) as { bot?: string; pairing?: string | null; owners?: string[]; error?: string };
          if (parsed.error) {
            const unknown = /unauthorized|not found/i.test(parsed.error);
            settle(this.set({ state: "error", error: unknown ? "Telegram does not know this token. Copy it again from @BotFather." : `Telegram: ${parsed.error}` }));
            continue;
          }
          if (token?.trim()) this.saveToken(value);
          this.watch();
          settle(this.set({ state: "on", bot: parsed.bot ?? null, pairing: parsed.pairing ?? null, owners: parsed.owners ?? [], error: null, hasToken: true }));
        }
      });
      child.on("error", (error) => settle(this.set({ state: "error", error: error.message })));
      child.on("exit", (code) => {
        if (this.child !== child) return;
        this.child = null;
        this.unwatch();
        const last = errors.trim().split("\n").filter(Boolean).at(-1) ?? "";
        const status = code === 0 || code === null ? { state: "off" as const } : { state: "error" as const, error: last || `the bridge stopped (exit ${code})` };
        settle(this.set(status));
      });
    });
  }

  async disconnect(): Promise<TelegramStatus> {
    const child = this.child;
    this.child = null;
    this.unwatch();
    if (child !== null && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
        child.once("exit", () => {
          clearTimeout(kill);
          resolve();
        });
        child.kill("SIGINT");
      });
    }
    return this.set({ state: "off", bot: this.status.bot, pairing: null });
  }

  async forget(): Promise<TelegramStatus> {
    await this.disconnect();
    rmSync(this.tokenFile, { force: true });
    return this.set({ hasToken: false, bot: null });
  }

  private fromStore() {
    const { owners, chats } = stored();
    return { owners, chats };
  }

  private watch(): void {
    this.unwatch();
    this.poll = setInterval(() => {
      const { owners, chats, pairing } = stored();
      if (owners.join() !== this.status.owners.join() || chats !== this.status.chats) {
        this.set({ owners, chats, pairing: owners.length > 0 ? null : pairing ?? this.status.pairing });
      }
    }, 2000);
  }

  private unwatch(): void {
    if (this.poll !== null) clearInterval(this.poll);
    this.poll = null;
  }

  private set(change: Partial<TelegramStatus>): TelegramStatus {
    this.status = { ...this.status, ...change };
    this.onChange(this.status);
    return this.status;
  }

  private savedToken(): string | null {
    try {
      const data = readFileSync(this.tokenFile);
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(data) : null;
    } catch {
      return null;
    }
  }

  private saveToken(token: string): void {
    if (!safeStorage.isEncryptionAvailable()) return;
    writeFileSync(this.tokenFile, safeStorage.encryptString(token), { mode: 0o600 });
    chmodSync(this.tokenFile, 0o600);
  }
}
