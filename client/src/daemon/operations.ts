import { DaemonError, errorFrom } from "./error";
import type { DaemonMethod, DaemonTransport } from "./transport";
import type { TaskWatchPut, TeamTask } from "../protocol/hub";
import type { Pairing } from "../remote";
import type { AgentCatalog, AgentChoice, AgentTool, BridgeProvider, CheckFailure, ClonedFolder, DaemonStatus, ForeignSession, GitHubRepos, LineRemark, OutgoingTask, PickedFolder, PullStanding, RemoteStatus, RoomOptions, SavedSession, SentTask, SessionFile, StartedRoom, TakenTask, TakeOptions, TaskWork, WatchedEvents, WorktreeStanding } from "./types";

type Continued = Pick<RoomOptions, "channel" | "audience" | "organization" | "relayOnRequest">;

/** The first host that takes a `channel`: an older daemon ignores the field and starts an ordinary private room. */
export const SHARING_HOST = "0.4.0";

/** Whether a host's version is `minimum` or newer, comparing the first three numbers; an unreadable version is not. */
export function hostAtLeast(version: string, minimum: string): boolean {
  const numbers = (text: string): number[] => text.split(".").slice(0, 3).map((part) => Number.parseInt(part, 10));
  const have = numbers(version);
  const need = numbers(minimum);
  for (const [index, wanted] of need.entries()) {
    const found = have[index];
    if (found === undefined || Number.isNaN(found)) return false;
    if (found !== wanted) return found > wanted;
  }
  return true;
}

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

  // Where a continued session is shown. An older daemon drops `audience` and `organization` here, and
  // a channel for another agent's session: refused before anything starts rather than shown wider.
  async function continuedBody({ channel, audience, organization, relayOnRequest = false }: Continued, imported: boolean): Promise<Record<string, unknown> | undefined> {
    if (channel !== undefined) await requireSharing();
    if ((audience !== undefined || organization !== undefined || (imported && channel !== undefined)) && (await status())?.continues !== true) throw new DaemonError(426, "host_too_old", "Plural on this computer is too old to choose who sees a continued session.");
    const body = { ...(channel === undefined ? {} : { visibility: "shared", channel }), ...(audience === undefined ? {} : { audience }), ...(organization === undefined ? {} : { organization }), ...(relayOnRequest ? { relay_on_request: true } : {}) };
    return Object.keys(body).length === 0 ? undefined : body;
  }

  async function status(): Promise<DaemonStatus | null> {
    try {
      const reply = await transport.send({ method: "GET", path: "/v1/status" });
      const body = reply.body as { daemon?: boolean; version?: string; linked?: boolean; audience?: boolean; continues?: boolean; worktrees?: boolean } | undefined;
      if (reply.status !== 200 || body?.daemon !== true) return null;
      return { version: body.version ?? "", linked: body.linked === true, ...(body.audience === true ? { audience: true } : {}), ...(body.continues === true ? { continues: true } : {}), ...(body.worktrees === true ? { worktrees: true } : {}) };
    } catch {
      return null;
    }
  }

  // A daemon older than SHARING_HOST answers 201 to a shared start and opens a private room. Asking first turns that into an error.
  // When nobody answers, the call itself says so.
  async function requireSharing(): Promise<void> {
    const found = await status();
    if (found !== null && !hostAtLeast(found.version, SHARING_HOST)) throw new DaemonError(426, "host_too_old", "Plural on this computer is too old to share a room.");
  }

  return {
    /** Whether a daemon answers. A page the browser keeps from reaching it looks the same as none. */
    status,

    /** Throws `host_too_old` when the daemon cannot share a room; for a caller that must know before it stops anything. */
    requireSharing,

    /** The linked account's email, or null on a computer that is not linked (the app's socket). */
    account: () => call<{ email: string | null }>("GET", "/v1/account"),

    /** The person chooses in the operating system's own dialog; null when they close it. */
    async pickFolder(): Promise<PickedFolder | null> {
      const picked = await call<{ folder: string | null; name?: string }>("POST", "/v1/folders/pick");
      return picked.folder === null ? null : { folder: picked.folder, name: picked.name ?? "" };
    },

    /** A folder the app chose in its own dialog, by its path, for an id (the app's socket only). */
    registerFolder: (path: string) => call<PickedFolder>("POST", "/v1/folders", { path }),

    /** The person's GitHub repositories, through the `gh` CLI on this computer; null from an older daemon. */
    githubRepos: () => orNull<GitHubRepos>("GET", "/v1/github/repos"),

    /** Clones a GitHub repository (`owner/name` or its link) into the projects folder, and names it like a picked one. */
    cloneRepo: (repo: string) => call<ClonedFolder>("POST", "/v1/github/clone", { repo }),

    /** The rooms hosts on this computer serve right now; null from an older daemon. */
    rooms: () => orNull<{ rooms: StartedRoom[] }>("GET", "/v1/rooms").then((found) => found?.rooms ?? null),

    async startRoom(folder: string, title: string, options: RoomOptions = {}): Promise<StartedRoom> {
      if (options.channel !== undefined) await requireSharing();
      // An older daemon would drop the field and let the agent work in the person's own checkout.
      if (options.worktree === true && (await status())?.worktrees !== true) throw new DaemonError(426, "no_worktrees", "Plural on this computer is too old to start a session in a worktree.");
      // An older daemon would drop the field and show the room to everyone: refused before it starts.
      if (options.audience !== undefined && options.audience !== "open" && (await status())?.audience !== true) throw new DaemonError(426, "host_too_old", "Plural on this computer is too old to limit who sees a room.");
      const body = { folder, title: title.trim() === "" ? null : title.trim(), ...(options.agent === undefined ? {} : { agent: options.agent }), ...(options.relayOnRequest === true ? { relay_on_request: true } : {}), ...(options.local === true ? { local: true } : {}), ...(options.channel === undefined ? {} : { visibility: "shared", channel: options.channel }), ...(options.audience === undefined ? {} : { audience: options.audience }), ...(options.organization === undefined ? {} : { organization: options.organization }), ...(options.worktree === true ? { worktree: true } : {}) };
      return call<StartedRoom>("POST", "/v1/rooms", body);
    },

    /**
     * Takes a team's task and starts a session for it, in a worktree cut from the base as the remote has it now (the app's
     * socket only). The hub gives it first; when the session does not start, the task is given back. Then send `taskStart`.
     */
    takeTask: (task: string, options: TakeOptions) =>
      call<TakenTask>("POST", `/v1/tasks/${encodeURIComponent(task)}/take`, { folder: options.folder, text_version: options.textVersion, ...(options.over === true ? { over: true } : {}), ...(options.agent === undefined ? {} : { agent: options.agent }), ...(options.relayOnRequest === true ? { relay_on_request: true } : {}) }),

    /** Fetches what a colleague sent for review into this person's own clone (`folder`), to read it. Nothing is checked out. */
    taskWork: (task: string, folder: string) => call<TaskWork>("POST", `/v1/tasks/${encodeURIComponent(task)}/change`, { folder }),
    /** Puts remarks on the task's pull request, in this person's name; `head` is the commit they read. */
    remarkOnTask: (task: string, head: string, remarks: readonly LineRemark[]) => call<{ url: string }>("POST", `/v1/tasks/${encodeURIComponent(task)}/remarks`, { head, remarks }),
    /** Has events of a repository suggest tasks in a channel (ADR 0061), and tells GitHub with this person's `gh`. `hook` is there when that did not work: then they set it up by hand. */
    watchEvents: (channel: string, watch: TaskWatchPut) => call<WatchedEvents>("PUT", `/v1/channels/${encodeURIComponent(channel)}/watches`, watch),

    /** `disconnected` is false when the webhook stayed on GitHub, where it does nothing any more. */
    unwatchEvents: (channel: string, watch: string) => call<{ disconnected: boolean }>("DELETE", `/v1/channels/${encodeURIComponent(channel)}/watches/${encodeURIComponent(watch)}`),

    /** The host of a room was offered to this person: start a host here that takes it over. It waits for the old host's agent to be idle, so it can take minutes. */
    takeOverRoom: (folder: string, link: string) => call<StartedRoom>("POST", "/v1/rooms/takeover", { folder, link }),

    stopRoom: (id: string) => call<void>("DELETE", room(id)),

    /** Opens a running room to people on other computers through the relay, or closes it to them. The agent and everyone on this computer go on. */
    setRoomRelay: (id: string, on: boolean) => call<StartedRoom>(on ? "PUT" : "DELETE", `${room(id)}/relay`),

    setRoomAgent: (id: string, agent: AgentChoice) => call<{ agent: string }>("PUT", `${room(id)}/agent`, { agent }),

    /** The sessions this computer keeps, newest first; null from an older daemon. */
    sessions: () => orNull<{ sessions: SavedSession[] }>("GET", "/v1/sessions").then((found) => found?.sessions ?? null),

    /** The same history, in the folder it worked in. With `relayOnRequest` it is off the relay, unless others could reach it when it last ran. */
    async resumeSession(id: string, options: Continued = {}): Promise<StartedRoom> {
      return call<StartedRoom>("POST", `${session(id)}/resume`, await continuedBody(options, false));
    },

    /** Other agents' sessions on this computer, newest first, or all of those in one folder (the app's socket only); null from an older daemon. */
    imports: (folder?: string) =>
      orNull<{ sessions: ForeignSession[] }>("GET", folder === undefined ? "/v1/imports" : `/v1/imports?folder=${encodeURIComponent(folder)}`).then((found) => found?.sessions ?? null),

    /** One of them by its id, however old; null when this computer has none, or its folder is gone. */
    importOf: (id: string) =>
      // An older daemon does not know the question and answers with its list.
      orNull<{ sessions: ForeignSession[] }>("GET", `/v1/imports?session=${encodeURIComponent(id)}`).then((found) => found?.sessions.find((item) => item.id === id) ?? null),

    /** Continues one of them as a Plural session in the folder it worked in, shown where `options` say, as a new room is. */
    async openImport(id: string, options: Continued = {}): Promise<StartedRoom> {
      return call<StartedRoom>("POST", `/v1/imports/${encodeURIComponent(id)}/open`, await continuedBody(options, true));
    },

    /** Removes a saved session and its history (the app's socket only). */
    deleteSession: (id: string) => call<void>("DELETE", session(id)),
    /** How far a session's worktree is from its base (the app's socket only, like the two below). */
    worktree: (id: string) => call<WorktreeStanding>("GET", `${session(id)}/worktree`),
    /** Commits what the session left and merges its branch into the base. The session goes on. */
    mergeWorktree: (id: string) => call<{ merged: number; base: string }>("POST", `${session(id)}/worktree`),
    /** Throws the session's work away with its worktree and branch, and stops it. */
    discardWorktree: (id: string) => call<void>("DELETE", `${session(id)}/worktree`),
    /** What a session's task would show the others (the app's socket only, like the next one). */
    outgoingTask: (id: string) => call<OutgoingTask>("GET", `${session(id)}/review`),
    /**
     * Sends it to them: the base merged in, the branch pushed, a pull request opened and the task in review. Refused as
     * `conflicts` when the base does not merge, with nothing pushed. May be sent again for later changes.
     */
    sendTask: (id: string, words: { title: string; text: string; files: string }) => call<SentTask>("POST", `${session(id)}/review`, words),
    /**
     * Commits and pushes the work so far, and offers the task with it to a colleague, or with null to whoever takes it
     * first (ADR 0063). `files` as for `sendTask`; the base is not merged in.
     */
    handOverTask: async (id: string, given: { toAccount: string | null; note: string; files: string }) => (await call<{ task: TeamTask }>("POST", `${session(id)}/task-handover`, { to_account: given.toAccount, note: given.note, files: given.files })).task,
    /** How its pull request stands on GitHub. Refused as `no_pull_request` or `not_yours` when there is none to follow. */
    pullRequest: (id: string) => call<PullStanding>("GET", `${session(id)}/pull-request`),
    /** The checks of that pull request that failed, with the end of their logs. */
    pullRequestFailures: async (id: string) => (await call<{ items: CheckFailure[] }>("GET", `${session(id)}/pull-request/failures`)).items,
    /** A text file of the folder a session works in. */
    sessionFile: (id: string, path: string) => call<SessionFile>("GET", `${session(id)}/file?path=${encodeURIComponent(path)}`),
    /** Writes it back (the app's socket only). Refused as `file_changed` when it is no longer what `version` was read from. */
    saveSessionFile: (id: string, file: { path: string; text: string; version: string }) => call<{ version: string }>("PUT", `${session(id)}/file`, file),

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
