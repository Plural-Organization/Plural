// What the desktop app's main process offers the page (see electron/preload.ts).
import { createDaemon, DaemonError, daemonMessage, daemonHubTransport, forwardTransport, type AgentCatalog, type AgentProvider, type AgentToolInfo, type ClientInfo, type Daemon, type DaemonRequest, type ForwardedReply, type HubTransport, type ReadinessState, trimEndChar } from "@plural/client";

// What the daemon reports about the AI on this computer: the same types the web page uses.
export type Catalog = AgentCatalog;
export type Preset = AgentProvider;
export type AgentTool = AgentToolInfo;
export type Readiness = ReadinessState;
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { trackTeam } from "~/lib/analytics";
import { clientFor } from "~/lib/client-info";
import type { BugReport, ReportAnswer } from "~/lib/report-schema";
import type { Claim, LinkRequest, Machine } from "~/shell/accounts";
import { browserShell } from "~/shell/browser";

/** The git worktree a session works in, on a branch cut from `base` (ADR 0044). */
export interface Worktree {
  branch: string;
  base: string;
  /** The repository folder it was cut from: the session is listed there, not under its own folder. */
  repo: string;
  /** The team's task it was made for (ADR 0058). */
  task?: string;
}

export interface SavedSession {
  room: string;
  title: string;
  /** The first prompt in one line; an older engine does not say. */
  asked?: string;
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
  /** The organization it was started in as a private session. */
  organization?: string;
  /** Shown in a hub channel; an older engine does not say. */
  shared?: boolean;
  worktree?: Worktree;
}

export interface Hosted {
  room: string;
  /** The whole path of the folder it works in. */
  folder: string;
  /** How this app enters it: on this computer itself where it can, so the link stays the same when the room is opened to others. */
  hostLink: string;
  guestLink: string;
  /** The host's link through the relay, or null while the room is off it and only this computer reaches it. */
  relayLink: string | null;
  note: string | null;
  /** Hosted by a program on this computer that is not the engine's daemon (a terminal): the app can open it, not end it. */
  external: boolean;
  /** The organization a private room is listed under. */
  organization?: string;
  worktree?: Worktree;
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

export type ChangeGroup = "conflict" | "modified" | "added" | "deleted" | "untracked";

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
  | {
      repo: true;
      branch: string | null;
      upstream: string | null;
      ahead: number;
      behind: number;
      hasHead: boolean;
      files: ChangedFile[];
      /** Whether there is anywhere to push to. */
      remote: boolean;
      /** What git is in the middle of, with the message it prepared for the commit that ends it. */
      operation: { kind: "merge" | "rebase" | "cherry-pick" | "revert"; message: string } | null;
      /** The last commit; `undo` is whether it can be taken back. */
      last: { sha: string; subject: string; at: string; undo: boolean } | null;
    };

/** A place in a file where git left both sides: the line of its opening marker, and what the markers call the sides. */
export interface Conflict {
  start: number;
  ours: string;
  theirs: string;
  text: string;
}

/** How much of a hunk is in the index. */
export type HunkStaged = "none" | "some" | "all";

/** One file's change against the last commit. */
export interface FileDiff {
  text: string;
  /** The diff is longer than is read: `text` ends early, in the middle of its last hunk. */
  cut: boolean;
  /** The file as it is on disk, for the lines around the hunks; null when it is gone, binary or too large. */
  after: string | null;
  /** For each hunk of `text`, in order. */
  staged: HunkStaged[];
  /** For a file with a conflict: which sides still have the file, and the places to choose in. */
  unmerged: { ours: boolean; theirs: boolean; conflicts: Conflict[] } | null;
}

export interface Commit {
  sha: string;
  subject: string;
  author: string;
  at: string;
  /** What the file was called then, in the history of one file. */
  path: string | null;
}

export interface CommitDetail extends Commit {
  message: string;
  files: ChangedFile[];
}

/** One file of a session's work, with its whole change since the work began. */
export interface WorkFile extends ChangedFile {
  text: string;
  /** `text` ends early, or was not read: it is too long. */
  cut: boolean;
}

export interface Work {
  /** The commit it is compared with. */
  since: string;
  files: WorkFile[];
}

export interface Stash {
  sha: string;
  subject: string;
  at: string;
}

/** Who wrote each line of a file: for each, from the first, which of the commits it is from. */
export interface Blame {
  commits: Commit[];
  lines: number[];
}

/** How a repository stands at a glance: the kind of change that asks for attention first. */
export type RepositoryState = "conflict" | "modified" | "added" | "deleted" | "clean" | "unreadable";

/** A repository of the session's folder: the folder itself (`path` is "") or one below it. */
export interface Repository {
  path: string;
  name: string;
  branch: string | null;
  changed: number;
  state: RepositoryState;
}

export interface Branch {
  /** The full ref, which is how a branch is named back. */
  ref: string;
  name: string;
  /** Only on a remote so far; switching to it makes the local branch. */
  remote: boolean;
  /** When its last commit was made. */
  at: string;
}

export interface TrayItem {
  room: string;
  id: string;
  kind: "approval" | "question" | "join";
  label: string;
  folder: boolean;
  /** The label holds all that the approval's own card says: only then it can be allowed from the menu. */
  whole: boolean;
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
  /** Whether the system lets Plural use the microphone, asking the first time; absent in a browser and older shells. */
  microphone?(): Promise<boolean>;
  /** The person chooses in the app's dialog; the engine names the folder with an id, and the path is for showing. */
  pickFolder(): Promise<{ folder: string; name: string; path: string } | null>;
  mcpRegistry(query: string, cursor: string | null): Promise<{ servers: unknown[]; metadata?: { nextCursor?: string } }>;
  /** The repositories of the session's folder; the other calls name one by its `path`. */
  gitRepositories(room: string): Promise<Repository[]>;
  gitStatus(room: string, repo: string): Promise<GitStatus>;
  gitDiff(room: string, repo: string, path: string, from: string | null): Promise<FileDiff>;
  gitDiscardFile(room: string, repo: string, path: string): Promise<void>;
  gitDiscardHunk(room: string, repo: string, path: string, hunk: string): Promise<void>;
  gitStageHunk(room: string, repo: string, path: string, hunk: string): Promise<void>;
  gitUnstageHunk(room: string, repo: string, path: string, hunk: string): Promise<void>;
  gitStage(room: string, repo: string, paths: string[]): Promise<void>;
  gitUnstage(room: string, repo: string, paths: string[]): Promise<void>;
  /** Answers the new commit's short hash. */
  gitCommit(room: string, repo: string, message: string, all: boolean): Promise<string>;
  gitBranches(room: string, repo: string): Promise<Branch[]>;
  gitSwitch(room: string, repo: string, ref: string): Promise<void>;
  gitCreateBranch(room: string, repo: string, name: string): Promise<void>;
  gitFetch(room: string, repo: string): Promise<void>;
  /** Fetches, then moves the branch forward; refused when it has commits of its own. */
  gitPull(room: string, repo: string): Promise<void>;
  /** Sends the branch to its remote, under its own name; never forced. */
  gitPush(room: string, repo: string): Promise<void>;
  /** Answers the message of the commit that was taken back; its changes are staged again. */
  gitUndoCommit(room: string, repo: string, sha: string): Promise<string>;
  gitResolveConflict(room: string, repo: string, path: string, index: number, text: string, take: "ours" | "theirs" | "both"): Promise<void>;
  /** Takes one side's whole file, or deletes it when that side did. */
  gitResolveFile(room: string, repo: string, path: string, take: "ours" | "theirs"): Promise<void>;
  /** A page of commits, of the branch or of one file. */
  gitLog(room: string, repo: string, path: string | null, skip: number): Promise<{ commits: Commit[]; more: boolean }>;
  /** A commit or a stash. */
  gitCommitDetail(room: string, repo: string, sha: string): Promise<CommitDetail>;
  gitCommitDiff(room: string, repo: string, sha: string, path: string, from: string | null): Promise<FileDiff>;
  /** As the last commit has the file, or as it was before a commit. */
  /** All the session did since `base` (a full ref or a commit; null is the last commit), committed or not. */
  gitWork(room: string, repo: string, base: string | null): Promise<Work>;
  /** A colleague's work between two commits, once `taskWork` fetched it. */
  gitBetween(base: string, head: string): Promise<Work>;
  gitBlame(room: string, repo: string, path: string, before: string | null): Promise<Blame>;
  gitStashes(room: string, repo: string): Promise<Stash[]>;
  /** Puts every change aside, new files too. */
  gitStash(room: string, repo: string, message: string): Promise<void>;
  gitApplyStash(room: string, repo: string, sha: string, drop: boolean): Promise<void>;
  gitDropStash(room: string, repo: string, sha: string): Promise<void>;
  /** The terminals of a session hosted here, this person's alone (ADR 0043). Only the desktop app has them (`can.terminal`). */
  terminals(room: string): Promise<TerminalInfo[]>;
  terminalOpen(room: string, cols: number, rows: number): Promise<TerminalOpened>;
  /** What it shows so far, and the rest comes to `onTerminal`; null for one that is gone. */
  terminalAttach(id: string): Promise<{ text: string; end: number; busy: boolean } | null>;
  terminalDetach(id: string): void;
  terminalWrite(id: string, data: string): void;
  terminalResize(id: string, cols: number, rows: number): void;
  /** So many characters more were drawn: a program that writes faster than that waits. */
  terminalSeen(id: string, count: number): void;
  terminalClose(id: string): void;
  onTerminal(listener: (event: TerminalEvent) => void): () => void;
  /** One step of the agent in a page of a session's own work (ADR 0065), named by its web contents. */
  browserRun(room: string, contents: number, step: BrowserStep): Promise<BrowserStepDone>;
  /** Forgets what the pages of a session's work stored. */
  browserForget(room: string): void;
  onBrowser(listener: (event: BrowserSaid) => void): () => void;
  copy(text: string): Promise<void>;
  paste(): Promise<string>;
  /** Shows the folder of a room hosted here in Finder. */
  reveal(room: string): Promise<string>;
  /** Opens a file a session's chat names that is not text in the program this computer has for it, or shows it in its folder; "" when it did. */
  openFile(room: string, path: string): Promise<string>;
  /** The code editors installed on this computer. */
  editors(): Promise<{ id: string; name: string; icon?: string | null }[]>;
  /** Opens the folder of a room hosted here, or one file of it (at a line), in an installed editor; "" when it opened, else why not. */
  openInEditor(id: string, room: string, file: string | null, line: number | null): Promise<string>;
  /** A picture from the chat: saved where the person picks, answering the path or null; or opened in the system viewer. */
  saveImage(name: string, data: Uint8Array): Promise<string | null>;
  openImage(name: string, data: Uint8Array): Promise<string>;
  /** A page that did not load in a frame of the app, with Chromium's number for why (-27: the site
   * forbids being shown inside another page). Only the desktop app can tell. */
  onFrameFailed(listener: (url: string, code: number) => void): () => void;
  /** Menu actions; "tray" comes with what was picked in the menu bar icon's menu. "open-link" says a `plural://` link waits. */
  onMenu(listener: (action: string, detail?: unknown) => void): () => void;
  /** The keys chosen in Settings, for the menu and the system-wide quick prompt. `recording`: new keys are being pressed, so the system-wide ones are let go. */
  setShortcuts(keys: Record<string, string>, recording: boolean): Promise<"on" | "taken" | "env">;
  /** The `plural://` link waiting for the page, as it reads after `#`, handed over once; null for none. */
  takeOpenedLink(): Promise<string | null>;
  /** Tells the menu bar icon what waits for the person. */
  setTray(payload: TrayPayload): void;
  openUrl(url: string): Promise<void>;
  /** `account` is null when this check could not learn it: what was known before stands. */
  engine(): Promise<{ engine: Engine; account: Account | null }>;
  installEngine(): Promise<{ opened: boolean; command: string }>;
  /** Looks for a newer release of this app and starts to download it; `onUpdate` tells how that goes. */
  updateCheck(): Promise<UpdateStatus>;
  onUpdate(listener: (status: UpdateStatus) => void): () => void;
  /** Quits and opens the downloaded version. */
  updateRestart(): void;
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
  /** Sends a problem the person reports, when they press Send. */
  sendReport(report: BugReport): Promise<ReportAnswer>;
}

/** Where the update of the app is (`desktop/electron/update.ts`). */
export interface UpdateStatus {
  /** False where the app cannot replace itself: only the installed Mac app can. */
  supported: boolean;
  current: string;
  latest: string | null;
  /** "ready": downloaded and checked, and in place after a restart. */
  stage: "none" | "downloading" | "ready";
  problem: string | null;
}

/** What the agent does in a page (`desktop/electron/browser.ts`). */
export interface BrowserStep {
  act: string;
  ref?: number | null;
  x?: number | null;
  y?: number | null;
  text?: string | null;
  accept?: boolean;
  site?: string | null;
  sites?: string[];
  opened?: boolean;
}

export interface BrowserStepDone {
  ok: boolean;
  text: string;
  site: string | null;
  picture?: string;
  /** Its scripts run without an end, or its process is gone. */
  stuck?: boolean;
  at?: { x: number; y: number };
}

export type BrowserSaid =
  | { type: "popup"; contents: number; url: string }
  | { type: "key"; contents: number; press: { key: string; code: string; meta: boolean; control: boolean; alt: boolean; shift: boolean } };

/** One terminal of a session (`desktop/electron/terminals.ts`). */
export interface TerminalInfo {
  id: string;
  title: string;
  /** A program runs in it, other than the shell. */
  busy: boolean;
  exit: number | null;
}

export type TerminalEvent = { type: "data"; id: string; text: string; end: number } | { type: "title"; id: string; title: string; busy: boolean } | { type: "exit"; id: string; code: number } | { type: "closed"; id: string };

export type TerminalOpened = { ok: true; terminal: TerminalInfo } | { ok: false; problem: "folder" | "limit" | "closed" | "failed"; detail: string };

export interface AnalyticsStatus {
  consent: "unknown" | "granted" | "denied";
  /** The yes was given before the notice asked about more: only what it covered is sent until it is asked again. */
  outdated: boolean;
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
  /** Run sessions on this device; false in a browser on a phone or tablet, where no engine runs. */
  host: boolean;
  /** Read and change the git folder of a session. */
  git: boolean;
  /** Show a folder in the file manager. */
  reveal: boolean;
  /** A terminal in a hosted session's folder: never in a page, which a hole in the site would turn into a shell here (ADR 0043). */
  terminal: boolean;
  /** Pages with tabs of their own beside the chat, where the agent tries what it builds (ADR 0065). */
  browser: boolean;
  /** List and remove the computers linked to the Plural account, which the browser does with the accounts service. */
  computers: boolean;
  /** Answer a computer's request to link itself to the account (`plural login`), which the browser's page does with the accounts service. */
  device: boolean;
  /**
   * Control a paired computer from this page (ADR 0020): a browser build made with VITE_REMOTE=true. Setting remote
   * access up on this computer, and its devices with host rights, is also in the desktop app (ADR 0039).
   */
  remote: boolean;
  /** Organizations, channels and shared rooms (ADR 0021): the desktop app always, a browser build made for a Plural with accounts. */
  hub: boolean;
  /** Continue this computer's Claude Code and Codex sessions, which its daemon lists only to the apps on it, never to a page. */
  imports: boolean;
}

/** The shell around the page: the desktop app's main process, or the browser (ADR 0022). */
export interface Shell extends PluralDesktop {
  kind: "desktop" | "browser";
  can: Capabilities;
  /** The person wants to run sessions on this computer: from now on a page tries to reach the engine here. The desktop app always does. */
  lookForEngine(): void;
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
    ? { ...window.plural, kind: "desktop", can: { host: true, git: true, reveal: true, terminal: true, browser: true, computers: false, device: false, remote: false, hub: true, imports: true }, lookForEngine: () => undefined, hubTransport: () => daemonHubTransport(forwardTransport((request) => window.plural!.daemon(request))), machines: async () => [], signedIn: async () => {
          const { account } = await window.plural!.engine();
          return { signedIn: account?.linked === true, email: account?.email ?? null };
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
  return createDaemon(
    forwardTransport(async (request) => {
      const reply = await shell().daemon(request);
      trackTeam(request, reply.status);
      return reply;
    }),
  );
}

/** What went wrong, in the app's language where it is known. Electron rejects with "Error invoking remote method 'x': Error: message"; keep the message. */
export function reason(error: unknown): string {
  if (error instanceof DaemonError) return heard(daemonMessage(error));
  const text = error instanceof Error ? error.message : String(error);
  return heard(text.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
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
