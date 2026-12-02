// Sessions this app hosts: each one is a `plural-host host` process in a project folder, started
// and configured the way the terminal client does it, so both share the saved model and keys.
import { Resolver } from "node:dns/promises";
import { userInfo } from "node:os";
import { planAgent } from "@plural/engine/agent";
import { loadKeys } from "@plural/engine/credentials";
import { freePort, startLocalHost, type HostHandle } from "@plural/engine/host-process";
import { setPresets, toConfig } from "@plural/engine/presets";
import { listSessions, type SessionInfo } from "@plural/engine/sessions";
import { loadSettings } from "@plural/engine/settings";
import { lanAddress, shareLaunch } from "@plural/engine/share";
import { startTunnel, type Tunnel, type TunnelKind } from "@plural/engine/tunnel";
import { tunnelError } from "./tunnels";
import { cached, engineSlots, forgetAnswers } from "./coalesce";

/** A session's own tunnel, as the Invite menu shows it. */
export interface TunnelStatus {
  kind: TunnelKind;
  /** starting: waiting for an address; live: links work; closed: the program stopped, links are dead. */
  state: "starting" | "live" | "closed";
  /** The public address (wss://…), once known. */
  url: string | null;
  /** The address this session had before it was started again, when it differs. */
  previous: string | null;
  error: string | null;
  /** The room, or null while a new session is still being started in `folder`. */
  room: string | null;
  folder: string;
}

export interface Hosted {
  room: string;
  folder: string;
  hostLink: string;
  guestLink: string;
  note: string | null;
  /** Through a relay or a tunnel, so invites work beyond this computer. */
  shared: boolean;
  share: Share;
  tunnel: TunnelStatus | null;
}

export type Share = "relay" | "local" | "tunnel";

/**
 * Waits until public DNS knows a new tunnel's name. cloudflared prints its address a few seconds
 * before the name resolves, and a lookup made too early is cached as "not found" by the guest's
 * computer for minutes; asking public resolvers directly keeps this computer's cache clean.
 */
async function resolvable(url: string, timeoutMs = 30_000): Promise<boolean> {
  const host = new URL(url).hostname;
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  resolver.setServers(["1.1.1.1", "8.8.8.8"]);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      if ((await resolver.resolve4(host)).length > 0) return true;
    } catch {
      // Not yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

/**
 * Asks the host through the tunnel, as a guest would. The host answers a plain request with 426
 * (it speaks WebSocket); Cloudflare's own 530 page or an ngrok error header means the tunnel does
 * not reach it. Answers what went wrong, or null when a guest can get through.
 */
async function reachable(url: string, timeoutMs = 25_000): Promise<string | null> {
  const address = `https://${new URL(url).host}/`;
  const until = Date.now() + timeoutMs;
  let problem = "the tunnel did not answer";
  while (Date.now() < until) {
    try {
      const response = await fetch(address, { signal: AbortSignal.timeout(6000), headers: { "ngrok-skip-browser-warning": "1" } });
      const ngrokError = response.headers.get("ngrok-error-code");
      if (response.status === 426 && ngrokError === null) return null;
      const page = await response.text();
      const code = /error code[:\s]*(\d{3,4})|Error (\d{4})/i.exec(page);
      problem = ngrokError !== null ? `ngrok answered ${ngrokError}` : `the tunnel answered ${response.status}${code ? ` (Cloudflare error ${code[1] ?? code[2]})` : ""}, so guests cannot reach this computer`;
    } catch (error) {
      problem = `the tunnel did not answer: ${error instanceof Error ? error.message : String(error)}`;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return problem;
}

/** The page on this computer talks to its own host directly, never out and back through the tunnel. */
function throughLoopback(link: string, port: number): string {
  const url = new URL(link);
  url.protocol = "ws:";
  url.host = `127.0.0.1:${port}`;
  return url.toString();
}

interface Entry {
  handle: HostHandle;
  /** The link this app connects with: through 127.0.0.1 for a tunnel. */
  hostLink: string;
  folder: string;
  note: string | null;
  shared: boolean;
  share: Share;
  tunnel: Tunnel | null;
  status: TunnelStatus | null;
}

/** The Plural relay lets a computer open five rooms at once; one is left for the terminal client. */
export const MAX_HOSTED = 4;

export class Hosts {
  private readonly running = new Map<string, Entry>();
  private readonly used = new Map<string, number>();
  /** The last tunnel address each room had, to tell people when a restart changed it. */
  private readonly addresses = new Map<string, string>();

  /** Hears every change of a tunnel's state, for the page. */
  constructor(private readonly onTunnel: (status: TunnelStatus) => void = () => undefined) {}

  /** The room the person is looking at now, so it is the last to be closed for room. */
  touch(room: string): void {
    if (this.running.has(room)) this.used.set(room, Date.now());
  }

  /** Stops the least recently looked-at sessions until one more fits; says which it stopped. */
  private async makeRoom(keep: string | null): Promise<string[]> {
    const stopped: string[] = [];
    while (this.running.size >= MAX_HOSTED) {
      const oldest = [...this.running.keys()].filter((room) => room !== keep).sort((a, b) => (this.used.get(a) ?? 0) - (this.used.get(b) ?? 0))[0];
      if (oldest === undefined) break;
      await this.stop(oldest);
      stopped.push(oldest);
    }
    return stopped;
  }

  get name(): string {
    return userInfo().username;
  }

  list(): Hosted[] {
    return [...this.running.entries()].map(([room, entry]) => this.describe(room, entry));
  }

  /** The saved sessions. Equal asks share one `plural-host sessions` process, and an answer lives a moment. */
  private readonly listed = cached(() => engineSlots(() => listSessions()), 2000);

  sessions(): Promise<SessionInfo[]> {
    return this.listed();
  }

  /** A new session in the folder, or a saved one continued when `resume` names it. */
  async start(folder: string, resume: string | null, share: Share | null = null, kind: TunnelKind | null = null): Promise<Hosted> {
    const known = resume === null ? undefined : this.running.get(resume);
    if (resume !== null && known !== undefined) {
      const same = share === null || (known.share === share && (share !== "tunnel" || known.status?.kind === (kind ?? known.status?.kind)));
      // A tunnel that closed is opened again by starting the session again.
      if (same && known.status?.state !== "closed") return this.describe(resume, known);
    }
    const settings = loadSettings();
    const named = ["--workspace", folder, "--name", this.name, ...(resume === null ? [] : ["--room", resume])];
    const port = await freePort();
    const mode: Share | null = share;
    let launch;
    let tunnel: Tunnel | null = null;
    let status: TunnelStatus | null = null;
    if (mode === "tunnel") {
      // The tunnel opens before a running session is stopped, so a tunnel that fails leaves it as it was.
      const tool: TunnelKind = kind ?? "cloudflared";
      const previous = resume === null ? null : (this.addresses.get(resume) ?? null);
      status = { kind: tool, state: "starting", url: null, previous, error: null, room: resume, folder };
      this.onTunnel(status);
      try {
        tunnel = await startTunnel(tool, port);
        await resolvable(tunnel.url);
      } catch (error) {
        const text = tunnelError(error instanceof Error ? error.message : String(error));
        // A session still on its live tunnel (or the relay) keeps it; a closed one shows the new error.
        const kept = known?.status;
        this.onTunnel(kept && kept.state !== "closed" ? kept : { ...status, state: "closed", url: kept?.url ?? null, previous: null, error: text });
        throw new Error(text);
      }
      // Still "starting": it is live once a guest's request gets through to the host.
      status = { ...status, url: tunnel.url, previous: previous !== null && previous !== tunnel.url ? previous : null };
      launch = { args: [...named, "--port", String(port), "--public-url", tunnel.url], note: null };
    } else {
      const choice = { share: mode ?? settings.share, relayUrl: settings.relayUrl };
      launch = shareLaunch(choice, [...named, "--port", String(port)], port, lanAddress());
    }
    if (resume !== null && known !== undefined) await this.stop(resume);
    await this.makeRoom(resume);
    let handle: HostHandle;
    try {
      handle = await startLocalHost(launch.args);
    } catch (error) {
      await tunnel?.stop();
      if (status !== null) this.onTunnel({ ...status, state: "closed", error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    try {
      setPresets(await handle.control.catalog());
      const plan = planAgent(settings, loadKeys(), { provider: null, model: null, effort: null });
      if (plan.problem !== null) {
        throw new Error(`${plan.problem}. Set a model up in the terminal client (plural, then F2) first.`);
      }
      if (plan.choice !== null) {
        const applied = await handle.control.configure(toConfig(plan.choice, plan.key));
        if (!applied.ok) throw new Error(`could not use the model: ${applied.error ?? "unknown error"}`);
      }
    } catch (error) {
      await handle.stop();
      await tunnel?.stop();
      if (status !== null) this.onTunnel({ ...status, state: "closed", error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    const entry: Entry = {
      handle,
      hostLink: tunnel === null ? handle.hostLink : throughLoopback(handle.hostLink, port),
      folder,
      note: launch.note,
      shared: mode === "tunnel" || !launch.args.includes("--local"),
      share: mode === "tunnel" ? "tunnel" : launch.args.includes("--local") ? "local" : "relay",
      tunnel,
      status: status === null ? null : { ...status, room: handle.room },
    };
    this.running.set(handle.room, entry);
    forgetAnswers();
    this.used.set(handle.room, Date.now());
    if (entry.status !== null && tunnel !== null) {
      this.addresses.set(handle.room, tunnel.url);
      this.onTunnel(entry.status);
      const problem = await reachable(tunnel.url);
      if (problem !== null) {
        // The session runs on; its tunnel is reported closed with what the guest would have met.
        await tunnel.stop();
        entry.status = { ...entry.status, state: "closed", error: problem };
        this.onTunnel(entry.status);
        return this.describe(handle.room, entry);
      }
      entry.status = { ...entry.status, state: "live" };
      this.onTunnel(entry.status);
      const room = handle.room;
      tunnel.onExit((reason) => {
        const current = this.running.get(room);
        if (current === undefined || current.tunnel !== tunnel || current.status === null) return;
        current.status = { ...current.status, state: "closed", error: tunnelError(reason) };
        this.onTunnel(current.status);
      });
    }
    return this.describe(handle.room, entry);
  }

  /** Switches the agent of a running session, as the terminal's model picker does. */
  async configure(room: string, preset: string, model: string | null): Promise<{ ok: boolean; error?: string }> {
    const entry = this.running.get(room);
    if (entry === undefined) return { ok: false, error: "the session is not running" };
    const settings = loadSettings();
    setPresets(await entry.handle.control.catalog());
    const plan = planAgent({ ...settings, agent: { ...(settings.agentChoices[preset as keyof typeof settings.agentChoices] ?? { preset, model: "", baseUrl: "", contextWindow: "" }), preset: preset as never, ...(model ? { model } : {}) } }, loadKeys(), { provider: null, model: null, effort: null });
    if (plan.problem !== null) return { ok: false, error: plan.problem };
    if (plan.choice === null) return { ok: true };
    const applied = await entry.handle.control.configure(toConfig(plan.choice, plan.key));
    return applied.ok ? { ok: true } : { ok: false, error: applied.error ?? "the host refused it" };
  }

  async stop(room: string): Promise<void> {
    const entry = this.running.get(room);
    if (entry === undefined) return;
    this.running.delete(room);
    this.used.delete(room);
    forgetAnswers();
    await Promise.all([entry.handle.stop(), entry.tunnel?.stop()]);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((room) => this.stop(room)));
  }

  private describe(room: string, entry: Entry): Hosted {
    return { room, folder: entry.folder, hostLink: entry.hostLink, guestLink: entry.handle.guestLink, note: entry.note, shared: entry.shared, share: entry.share, tunnel: entry.status };
  }
}
