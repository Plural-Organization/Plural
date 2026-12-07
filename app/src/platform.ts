// What the desktop app's main process offers the page (see electron/preload.ts).
import { createDaemon, DaemonError, daemonMessage, daemonHubTransport, forwardTransport, type AgentCatalog, type AgentProvider, type AgentToolInfo, type ClientInfo, type Daemon, type DaemonRequest, type ForwardedReply, type HubTransport, type ReadinessState, trimEndChar } from "@plural/client";

// What the daemon reports about the AI on this computer: the same types the web page uses.
export type Catalog = AgentCatalog;
export type Preset = AgentProvider;
export type AgentTool = AgentToolInfo;
export type Readiness = ReadinessState;
import { t } from "~/i18n";
import { clientFor } from "~/lib/client-info";
import type { Claim, LinkRequest, Machine } from "~/shell/accounts";
import { browserShell } from "~/shell/browser";

export interface SavedSession {
  room: string;
  title: string;
  workspace: string | null;
  host_name: string | null;
  created_at: string;
  updated_at: string;
  prompts: number;
  people: number;
  /** The session this one was branched from; an older engine does not say. */
  forked_from?: string | null;
  /** The prompt of that session it was cut before; an older engine does not say. */
  forked_before?: string | null;
  /** The folder it works in, as the engine names it: an id to start another session in it, and its path. Gone folders have none. */
  project?: { id: string; name: string; path?: string };
  /** Hosted by a program on this computer right now. */
  running?: boolean;
  /** Shown in a hub channel; an older engine does not say. */
  shared?: boolean;
}

export interface Hosted {
  room: string;
  /** The whole path of the folder it works in. */
  folder: string;
  hostLink: string;
  guestLink: string;
  note: string | null;
  /** Hosted by a program on this computer that is not the engine's daemon (a terminal): the app can open it, not end it. */
  external: boolean;
}

export interface Engine {
  installed: boolean;
  command: string;
  problem: string | null;
}

export interface Account {
  linked: boolean;
  email: string | null;
  expiresAt: string | null;
}

export interface LoginEvent {
  url?: string;
  code?: string;
  email?: string;
  error?: string;
}

export interface StepResult {
  ok: boolean;
  message: string;
}

export interface TeamInfo {
  id: string;
  name: string;
  as: string;
  role: string;
  /** The relay the team lives on, "" when unknown. */
  relay: string;
  current: boolean;
}

/** Why a team command failed: "signin" needs a Plural account, "bad-code" a fresh invite code. */
export type TeamProblem = "signin" | "bad-code" | "name-taken" | "owner" | "full" | "unreachable" | "no-team" | "not-member" | "expired" | "tunnel-closed" | "bad-name" | "other";

export type TeamFailure = { ok: false; problem: TeamProblem; message: string };

export interface TeamMember {
  name: string;
  role: "owner" | "member";
}

export type ChangeGroup = "modified" | "added" | "deleted" | "untracked";

export interface ChangedFile {
  path: string;
  /** The old path of a rename. */
  from: string | null;
  group: ChangeGroup;
  staged: boolean;
  unstaged: boolean;
  added: number;
  removed: number;
  binary: boolean;
}

export type GitStatus =
  | { repo: false }
  | { repo: true; branch: string | null; upstream: string | null; ahead: number; behind: number; hasHead: boolean; files: ChangedFile[] };

export interface TrayItem {
  room: string;
  id: string;
  kind: "approval" | "question" | "join";
  label: string;
  folder: boolean;
}

export interface TrayPayload {
  items: TrayItem[];
  strings: Record<"allow" | "allowRead" | "reject" | "open" | "openPlural" | "mission" | "quick" | "nothing" | "waiting" | "quit", string>;
}

export type TrayAction = { action: "allow" | "allow-read" | "reject" | "open"; room: string; id: string } | { action: "mission" | "quick" };

export interface PluralDesktop {
  /** A call to the engine's daemon, sent by the main process over its socket (ADR 0022). */
  daemon(request: DaemonRequest): Promise<ForwardedReply>;
  /** Counts that an agent was set up (opt-in usage data); the main process names the provider and the model's family. */
  agentConfigured(provider: string, model: string | null): void;
  whoami(): Promise<{ name: string; platform: string }>;
  /** The person chooses in the app's dialog; the engine names the folder with an id, and the path is for showing. */
  pickFolder(): Promise<{ folder: string; name: string; path: string } | null>;
  mcpRegistry(query: string, cursor: string | null): Promise<{ servers: unknown[]; metadata?: { nextCursor?: string } }>;
  gitStatus(room: string): Promise<GitStatus>;
  gitDiff(room: string, path: string): Promise<string>;
  gitDiscardFile(room: string, path: string): Promise<void>;
  gitDiscardHunk(room: string, path: string, hunk: string): Promise<void>;
  gitStage(room: string, paths: string[]): Promise<void>;
  gitUnstage(room: string, paths: string[]): Promise<void>;
  /** Answers the new commit's short hash. */
  gitCommit(room: string, message: string, all: boolean): Promise<string>;
  copy(text: string): Promise<void>;
  paste(): Promise<string>;
  reveal(folder: string): Promise<string>;
  /** A picture from the chat: saved where the person picks, answering the path or null; or opened in the system viewer. */
  saveImage(name: string, data: Uint8Array): Promise<string | null>;
  openImage(name: string, data: Uint8Array): Promise<string>;
  /** Menu actions; "tray" comes with what was picked in the menu bar icon's menu. */
  onMenu(listener: (action: string, detail?: unknown) => void): () => void;
  /** Tells the menu bar icon what waits for the person. */
  setTray(payload: TrayPayload): void;
  openUrl(url: string): Promise<void>;
  engine(): Promise<{ engine: Engine; account: Account }>;
  teams(): Promise<TeamInfo[]>;
  useTeam(id: string): Promise<{ ok: boolean; message: string }>;
  teamCreate(name: string, member: string): Promise<{ ok: true; team: string; code: string; relay: string } | TeamFailure>;
  teamJoin(code: string, member: string, relay: string | null): Promise<{ ok: true; message: string } | TeamFailure>;
  /** Invite codes are reusable; `permanent` says it does not expire. */
  teamInvite(): Promise<{ ok: true; code: string; command: string; permanent: boolean } | TeamFailure>;
  teamMembers(): Promise<{ ok: true; team: string; members: TeamMember[] } | TeamFailure>;
  /** `local`: the relay had already dropped this computer, so the team was only forgotten here. */
  teamLeave(): Promise<{ ok: true; message: string; local: boolean } | TeamFailure>;
  installEngine(): Promise<{ opened: boolean; command: string }>;
  /** Looks for a newer release of this app; `supported` is false where the app cannot replace itself (not an installed Mac app). */
  updateCheck(): Promise<{ supported: boolean; current: string; latest: string | null; problem: string | null }>;
  /** Downloads and installs the release `updateCheck` found, and restarts the app; it answers only when that failed. */
  updateInstall(): Promise<{ ok: false; message: string }>;
  login(): Promise<void>;
  loginCancel(): Promise<void>;
  logout(): Promise<void>;
  onLogin(listener: (event: LoginEvent) => void): () => void;
  /** Whether the mic can turn speech into text here, and through what. */
  voice(): Promise<{ ready: boolean; via: "openai" | "groq" | "macos" | null }>;
  transcribe(audio: Uint8Array, lang: string): Promise<{ ok: true; text: string; engine: "apple" | "whisper" } | { ok: false; problem: "setup" | "permission" | "language" | "failed"; message: string }>;
  /** Usage data: what the person chose, and whether this shell sends at all. */
  analytics(): Promise<AnalyticsStatus | null>;
  setAnalytics(on: boolean): Promise<AnalyticsStatus | null>;
  analyticsHeard(answer: string | null): Promise<void>;
  analyticsFirstRun(): Promise<void>;
  track(name: string, properties?: Record<string, string | number | boolean>): void;
}

export interface AnalyticsStatus {
  consent: "unknown" | "granted" | "denied";
  active: boolean;
  heardFrom: string | null;
}

declare global {
  interface Window {
    plural?: PluralDesktop;
  }
}

/** What only one shell can do. A screen asks before it offers something that needs this computer. */
export interface Capabilities {
  /** Read and change the git folder of a session. */
  git: boolean;
  /** The v1 teams, kept by the command line until organizations replace them. */
  teams: boolean;
  /** Show a folder in the file manager. */
  reveal: boolean;
  /** List and remove the computers linked to the Plural account, which the browser does with the accounts service. */
  computers: boolean;
  /** Answer a computer's request to link itself to the account (`plural login`), which the browser's page does with the accounts service. */
  device: boolean;
  /**
   * Control a paired computer from this page, and set remote access up on the computer it runs on (ADR 0020). Browser
   * only, and only in a build made with VITE_REMOTE=true: the desktop app's daemon routes carry nothing of it.
   */
  remote: boolean;
  /** Organizations, channels and shared rooms (ADR 0021): the desktop app always, a browser build made for a Plural with accounts. */
  hub: boolean;
}

/** The shell around the page: the desktop app's main process, or the browser (ADR 0022). */
export interface Shell extends PluralDesktop {
  kind: "desktop" | "browser";
  can: Capabilities;
  /** The way to the hub: with the page's own sign-in in a browser, as the computer's account in the desktop app. */
  hubTransport(): HubTransport;
  /** The computers linked to the signed-in account; empty where `can.computers` is false. */
  machines(): Promise<Machine[]>;
  revokeMachine(id: string): Promise<void>;
  /** Whether the person is signed in to Plural, and as whom. The browser asks the accounts service alone, not the program on this computer. */
  signedIn(): Promise<{ signedIn: boolean; email: string | null }>;
  /** A one-time code to link a computer from its terminal with `plural login --code`. */
  createClaim(): Promise<Claim>;
  linkRequest(code: string): Promise<LinkRequest>;
  answerLinkRequest(code: string, approve: boolean): Promise<void>;
  /** A single-use ticket for the relay that joins this device to a computer of the account (`can.remote`). */
  remoteTicket(): Promise<string>;
}

let current: Shell | null = null;

const browserOnly = (): Promise<never> => Promise.reject(new Error("That is done from the Plural page in a browser."));

/** The bridge of the desktop app when there is one, else the browser's own ways of doing the same. */
export function shell(): Shell {
  current ??= window.plural
    ? { ...window.plural, kind: "desktop", can: { git: true, teams: true, reveal: true, computers: false, device: false, remote: false, hub: true }, hubTransport: () => daemonHubTransport(forwardTransport((request) => window.plural!.daemon(request))), machines: async () => [], signedIn: async () => {
          const { account } = await window.plural!.engine();
          return { signedIn: account.linked, email: account.email };
        }, revokeMachine: browserOnly, createClaim: browserOnly, linkRequest: browserOnly, answerLinkRequest: browserOnly, remoteTicket: browserOnly }
    : browserShell();
  return current;
}

/** What a session client tells a host about this page: the shell it runs in and the app's version. */
export function clientInfo(): ClientInfo {
  return clientFor(shell().kind, __PLURAL_APP_VERSION__);
}

/** The daemon's calls, the same everywhere: through the main process in the app, over loopback in a browser. */
export function daemon(): Daemon {
  return createDaemon(forwardTransport((request) => shell().daemon(request)));
}

/** Electron rejects with "Error invoking remote method 'x': Error: message"; keep the message. */
export function reason(error: unknown): string {
  if (error instanceof DaemonError) return daemonMessage(error);
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

export function folderName(path: string): string {
  return trimEndChar(path, "/").split("/").pop() || path;
}

export function ago(iso: string, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return t("now");
  if (seconds < 3600) return t("{n}m", { n: Math.floor(seconds / 60) });
  if (seconds < 86_400) return t("{n}h", { n: Math.floor(seconds / 3600) });
  if (seconds < 7 * 86_400) return t("{n}d", { n: Math.floor(seconds / 86_400) });
  return t("{n}w", { n: Math.floor(seconds / (7 * 86_400)) });
}

/** "just now" or "6m ago", in the app's language. */
export function agoPhrase(iso: string, now: number = Date.now()): string {
  if (now - new Date(iso).getTime() < 60_000) return t("just now");
  return t("{time} ago", { time: ago(iso, now) });
}
