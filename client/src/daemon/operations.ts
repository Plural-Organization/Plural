import { DaemonError, errorFrom } from "./error";
import type { DaemonMethod, DaemonTransport } from "./transport";
import type { RoomPass } from "../protocol/hub";
import type { Pairing } from "../remote";
import type { AgentCatalog, AgentChoice, AgentTool, BridgeProvider, ComputerTeam, DaemonStatus, PickedFolder, RemoteStatus, RoomOptions, SavedSession, StartedRoom } from "./types";

// What a client asks of the daemon on its computer, in one place for every client (ADR 0022). The
// transport decides how a request travels; nothing here knows whether it goes by `fetch` or through
// the desktop app's main process.
export function createDaemon(transport: DaemonTransport) {
  async function call<T>(method: DaemonMethod, path: string, body?: unknown): Promise<T> {
    const reply = await transport.send(body === undefined ? { method, path } : { method, path, body });
    if (reply.status >= 400) throw errorFrom(reply.status, reply.body);
    return reply.body as T;
  }

  // An older daemon has no such route: it answers 404 and the caller says there is nothing to offer.
  async function orNull<T>(method: DaemonMethod, path: string, body?: unknown): Promise<T | null> {
    try {
      return await call<T>(method, path, body);
    } catch (error) {
      if (error instanceof DaemonError && error.status === 404) return null;
      throw error;
    }
  }

  const room = (id: string): string => `/v1/rooms/${encodeURIComponent(id)}`;
  const session = (id: string): string => `/v1/sessions/${encodeURIComponent(id)}`;
  const bridge = (id: string): string => `/v1/bridges/${encodeURIComponent(id)}`;

  return {
    /** Whether a daemon answers. A page the browser keeps from reaching it looks the same as none. */
    async status(): Promise<DaemonStatus | null> {
      try {
        const reply = await transport.send({ method: "GET", path: "/v1/status" });
        const body = reply.body as { daemon?: boolean; version?: string; linked?: boolean } | undefined;
        if (reply.status !== 200 || body?.daemon !== true) return null;
        return { version: body.version ?? "", linked: body.linked === true };
      } catch {
        return null;
      }
    },

    /** The linked account's email, or null on a computer that is not linked (the app's socket). */
    account: () => call<{ email: string | null }>("GET", "/v1/account"),

    /** The person chooses in the operating system's own dialog; null when they close it. */
    async pickFolder(): Promise<PickedFolder | null> {
      const picked = await call<{ folder: string | null; name?: string }>("POST", "/v1/folders/pick");
      return picked.folder === null ? null : { folder: picked.folder, name: picked.name ?? "" };
    },

    /** A folder the app chose in its own dialog, by its path, for an id (the app's socket only). */
    registerFolder: (path: string) => call<PickedFolder>("POST", "/v1/folders", { path }),

    /** The rooms hosts on this computer serve right now; null from an older daemon. */
    rooms: () => orNull<{ rooms: StartedRoom[] }>("GET", "/v1/rooms").then((found) => found?.rooms ?? null),

    startRoom(folder: string, title: string, options: RoomOptions = {}): Promise<StartedRoom> {
      const body = { folder, title: title.trim() === "" ? null : title.trim(), ...(options.agent === undefined ? {} : { agent: options.agent }), ...(options.relay === undefined ? {} : { relay: options.relay.trim() }), ...(options.team === undefined ? {} : { team: options.team }), ...(options.local === true ? { local: true } : {}) };
      return call<StartedRoom>("POST", "/v1/rooms", body);
    },

    /** The host of a room was offered to this person: start a host here that takes it over. It waits for the old host's agent to be idle, so it can take minutes. */
    takeOverRoom: (folder: string, link: string) => call<StartedRoom>("POST", "/v1/rooms/takeover", { folder, link }),

    stopRoom: (id: string) => call<void>("DELETE", room(id)),

    setRoomAgent: (id: string, agent: AgentChoice) => call<{ agent: string }>("PUT", `${room(id)}/agent`, { agent }),

    /** The sessions this computer keeps, newest first; null from an older daemon. */
    sessions: () => orNull<{ sessions: SavedSession[] }>("GET", "/v1/sessions").then((found) => found?.sessions ?? null),

    /** The same history, in the folder it worked in, on this computer's relay or its team's. */
    resumeSession: (id: string) => call<StartedRoom>("POST", `${session(id)}/resume`),

    /** Removes a saved session and its history (the app's socket only). */
    deleteSession: (id: string) => call<void>("DELETE", session(id)),

    /** What this computer starts rooms with when a client says nothing. */
    async settings(): Promise<{ relay: string }> {
      const found = await call<{ relay: string | null }>("GET", "/v1/settings");
      return { relay: found.relay ?? "" };
    },

    /** The teams this computer is in, after it asked the relays for the account's; null from an older daemon. */
    teams: () => orNull<{ teams: ComputerTeam[] }>("GET", "/v1/teams").then((found) => found?.teams ?? null),

    /** A short pass into a shared room for the device key `key`, asked of the hub as this computer's account (the app's socket only; a page asks the hub itself). */
    roomPass: (channel: string, id: string, key: string) => call<RoomPass>("POST", `/v1/hub/channels/${encodeURIComponent(channel)}/rooms/${encodeURIComponent(id)}/pass`, { key }),

    // The agent this computer runs.
    agentCatalog: () => call<AgentCatalog>("GET", "/v1/agent"),
    saveAgent: (agent: AgentChoice) => call<void>("PUT", "/v1/agent", { agent }),
    /** The key goes to the daemon and is never sent back. */
    saveKey: (preset: string, key: string) => call<void>("PUT", "/v1/agent/key", { preset, key }),
    forgetKey: (preset: string) => call<void>("DELETE", `/v1/agent/key/${encodeURIComponent(preset)}`),
    testAgent: (choice: AgentChoice, key?: string) => call<{ message: string }>("POST", "/v1/agent/test", { choice, ...(key === undefined || key === "" ? {} : { key }) }),
    installTool: (tool: AgentTool) => call<void>("POST", "/v1/agent/install", { tool }),
    installExtra: (extra: string) => call<void>("POST", "/v1/agent/install", { extra }),
    /** Opens a terminal on that computer running the CLI's own sign-in. */
    signIn: (tool: AgentTool) => call<{ command: string }>("POST", "/v1/agent/sign-in", { tool }),

    // The chat apps this computer can connect.
    bridges: () => call<{ providers: BridgeProvider[] }>("GET", "/v1/bridges").then((found) => found.providers),
    /** A blank secret keeps the one already saved. */
    saveBridge: (id: string, values: Record<string, string>, enabled?: boolean) => call<void>("PUT", bridge(id), { values, ...(enabled === undefined ? {} : { enabled }) }),
    removeBridge: (id: string) => call<void>("DELETE", bridge(id)),
    /** Connects once with what is saved and what is typed, and says who the bot is. Nothing is saved. */
    testBridge: (id: string, values: Record<string, string>) => call<{ identity: string }>("POST", `${bridge(id)}/test`, { values }).then((found) => found.identity),
    renewPairing: (id: string) => call<{ pairing: string }>("POST", `${bridge(id)}/pairing`).then((found) => found.pairing),
    removeOwner: (id: string, person: string) => call<void>("DELETE", `${bridge(id)}/owners/${encodeURIComponent(person)}`),

    // Remote access of this computer (ADR 0020). Whatever widens access waits for a yes in the computer's own dialog.
    remoteStatus: () => orNull<RemoteStatus>("GET", "/v1/remote"),
    setRemote: (enabled: boolean) => call<void>("PUT", "/v1/remote", { enabled }),
    shareProject: (folder: string) => call<void>("POST", "/v1/remote/projects", { folder }),
    unshareProject: (id: string) => call<void>("DELETE", `/v1/remote/projects/${encodeURIComponent(id)}`),
    openPairing: () => call<Pairing>("POST", "/v1/remote/pair"),
    revokeDevice: (key: string) => call<void>("DELETE", `/v1/remote/devices/${encodeURIComponent(key)}`),
  };
}

export type Daemon = ReturnType<typeof createDaemon>;
