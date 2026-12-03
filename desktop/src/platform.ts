// What the desktop app's main process offers the page (see electron/preload.ts).
import { createDaemon, forwardTransport, type Daemon, type DaemonRequest, type ForwardedReply } from "@plural/client";
import { t } from "~/i18n";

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
}

export interface Hosted {
  room: string;
  folder: string;
  hostLink: string;
  guestLink: string;
  note: string | null;
  shared: boolean;
  share: ShareMode;
  tunnel: TunnelStatus | null;
}

export type ShareMode = "relay" | "local" | "tunnel";

/** A session's own tunnel (see electron/hosts.ts). */
export interface TunnelStatus {
  kind: TunnelKind;
  state: "starting" | "live" | "closed";
  url: string | null;
  previous: string | null;
  error: string | null;
  room: string | null;
  folder: string;
}


export interface TelegramStatus {
  state: "off" | "starting" | "on" | "error";
  hasToken: boolean;
  bot: string | null;
  pairing: string | null;
  owners: string[];
  chats: number;
  error: string | null;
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

export interface Readiness {
  state: string;
  detail: string;
  command: string | null;
}

export interface Preset {
  id: string;
  label: string;
  provider: string;
  baseUrl: string;
  needsKey: boolean;
  editableUrl: boolean;
  models: string[];
  hint: string;
  connection: string;
  keyEnv: string[];
  extra: string | null;
  tool: string | null;
  readiness: Readiness;
  key: { set: boolean; source: string | null; last4: string | null };
  saved: { preset: string; model: string } | null;
}

export interface AgentTool {
  id: string;
  label: string;
  installed: boolean;
  command: string;
  canInstall: boolean;
  login: string;
}

export interface Catalog {
  presets: Preset[];
  current: { preset: string; model: string };
  local: { name: string; preset: string; baseUrl: string; models: string[] }[];
  tools: AgentTool[];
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

export type TunnelKind = "cloudflared" | "ngrok";

/** A tunnel program on this computer (see electron/tunnels.ts). */
export interface TunnelTool {
  kind: TunnelKind;
  path: string | null;
  ready: boolean;
  version: string | null;
  /** What stops it now: not installed, or ngrok without its account token. */
  problem: "missing" | "no-token" | null;
  install: string;
  setup: string | null;
}

export interface HostedTeam {
  team: string;
  relay: string;
  code: string;
  joinCommand: string;
  tunnel: TunnelKind;
  lost: string | null;
}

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
  kind: "approval" | "question";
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
  whoami(): Promise<{ name: string; platform: string }>;
  pickFolder(): Promise<{ folder: string; name: string } | null>;
  sessions(): Promise<SavedSession[]>;
  hosted(): Promise<Hosted[]>;
  start(folder: string, resume: string | null, share?: ShareMode | null, tunnel?: TunnelKind | null): Promise<Hosted>;
  onTunnel(listener: (status: TunnelStatus) => void): () => void;
  stop(room: string): Promise<void>;
  touch(room: string): Promise<void>;
  mcpRegistry(query: string, cursor: string | null): Promise<{ servers: unknown[]; metadata?: { nextCursor?: string } }>;
  configure(room: string, preset: string, model: string | null): Promise<{ ok: boolean; error?: string }>;
  deleteSession(room: string): Promise<void>;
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
  /** cloudflared and ngrok: whether each is installed, and ready (ngrok needs its token once). */
  tunnelTools(): Promise<TunnelTool[]>;
  /** The team this app hosts through a tunnel, while it runs. */
  hostedTeam(): Promise<HostedTeam | null>;
  hostTeam(name: string, member: string, kind: TunnelKind): Promise<({ ok: true } & HostedTeam) | { ok: false; message: string }>;
  /** Disbands the hosted team and stops its tunnel and relay. */
  stopHostingTeam(): Promise<void>;
  /** Steps while a hosted team starts, and a change when its tunnel or relay stops. */
  onTeamHost(listener: (event: { step?: string; changed?: boolean }) => void): () => void;
  installEngine(): Promise<{ opened: boolean; command: string }>;
  login(): Promise<void>;
  loginCancel(): Promise<void>;
  logout(): Promise<void>;
  onLogin(listener: (event: LoginEvent) => void): () => void;
  catalog(): Promise<Catalog>;
  agentKey(provider: string, key: string): Promise<StepResult>;
  agentForgetKey(provider: string): Promise<StepResult>;
  agentUse(provider: string, model: string | null): Promise<StepResult>;
  agentTest(provider: string, model: string | null): Promise<StepResult>;
  agentInstall(part: string): Promise<StepResult>;
  agentSignIn(tool: string): Promise<StepResult>;
  /** Whether the mic can turn speech into text here, and through what. */
  voice(): Promise<{ ready: boolean; via: "openai" | "groq" | "macos" | null }>;
  transcribe(audio: Uint8Array, lang: string): Promise<{ ok: true; text: string; engine: "apple" | "whisper" } | { ok: false; problem: "setup" | "permission" | "language" | "failed"; message: string }>;
  telegram(): Promise<TelegramStatus>;
  telegramConnect(token: string | null): Promise<TelegramStatus>;
  telegramDisconnect(): Promise<TelegramStatus>;
  telegramForget(): Promise<TelegramStatus>;
  onTelegram(listener: (status: TelegramStatus) => void): () => void;
  /** Usage data: what the person chose, and whether this build sends at all (see electron/analytics.ts). */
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

export function desktop(): PluralDesktop {
  if (window.plural === undefined) {
    throw new Error("Plural's desktop bridge is missing: open this page from the Plural app.");
  }
  return window.plural;
}

/** The daemon's calls, the same as the web page makes, sent through the main process (ADR 0022). */
export function daemon(): Daemon {
  return createDaemon(forwardTransport((request) => desktop().daemon(request)));
}

/** Electron rejects with "Error invoking remote method 'x': Error: message"; keep the message. */
export function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

export function folderName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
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
