import type { TaskWatch, TaskWatchHook, TeamTask } from "../protocol/hub";

export interface DaemonStatus {
  version: string;
  linked: boolean;
  /** Takes `audience` and `organization` when it starts a room; an older daemon ignores both. */
  audience?: boolean;
  /** Takes them when it continues a saved session or another agent's too; an older daemon ignores them there. */
  continues?: boolean;
  /** Starts a room in a git worktree of its own when asked; an older daemon would start it in the folder itself. */
  worktrees?: boolean;
}

/** A session that works in a git worktree of its own, on a branch cut from `base`. */
export interface SessionWorktree {
  branch: string;
  base: string;
  /** The repository folder it was cut from: the session is listed with that folder's others. */
  repo: DaemonProject;
  /** The team's task it was made for; `base` is then the remote's branch. */
  task?: string;
}

/** Taking a team's task: the clone to work in, and the version of the text that was read. */
export interface TakeOptions {
  folder: string;
  textVersion: number;
  /** An admin takes it from who has it. */
  over?: boolean;
  agent?: AgentChoice;
  relayOnRequest?: boolean;
}

/** The room a taken task got, on a branch of its own. Its first prompt is still to be sent: `taskStart`. */
export interface TakenTask extends StartedRoom {
  task: TeamTask;
  branch: string;
  base: string;
  /** The branch holds work somebody pushed for this task before. */
  continued: boolean;
}

/** Events that now suggest tasks. `hook` is there when this person's `gh` could not tell GitHub: `page` is where to add it by hand. */
export interface WatchedEvents {
  watch: TaskWatch;
  hook: (TaskWatchHook & { page: string }) | null;
}

/** What sending a session's task for review would push. Looking at it sends nothing. */
export interface OutgoingTask {
  task: TeamTask;
  branch: string;
  base: string;
  /** The base as git names it in the session's folder, such as `origin/main`. */
  upstream: string;
  /** The subjects of the commits, oldest first; with a pull request, those it does not have yet. */
  commits: string[];
  /** Files that are committed first. */
  uncommitted: string[];
  /** Names that list; sending says which one was seen, and no other files are committed. */
  files: string;
  /** Whether a pull request can be opened from here, or only its page offered. */
  opens: boolean;
}

/** A task that was sent for review. */
export interface SentTask {
  task: TeamTask;
  pull_request: string | null;
  /** The page to open the pull request on by hand; null for a repository that is not on GitHub. */
  page: string | null;
}

/** The work on a colleague's task, fetched to be read: the clone it is in, and the commits it is between. */
export interface TaskWork {
  path: string;
  base: string;
  head: string;
}

/** What is said about a line of a change; `old` is one that was removed. */
export interface LineRemark {
  path: string;
  line: number;
  old: boolean;
  text: string;
}

/** What a reviewer wrote on a pull request and nobody resolved. Written by others: show it as text. */
export interface PullRemark {
  id: string;
  author: string;
  text: string;
  url: string;
  path: string | null;
  line: number | null;
}

export interface FailedCheck {
  name: string;
  url: string | null;
}

/** How the pull request of a session's task stands on GitHub. */
export interface PullStanding {
  url: string;
  number: number;
  state: "open" | "closed" | "merged";
  head: string;
  /** `failed` only once nothing runs any more. */
  checks: "none" | "running" | "failed" | "passed";
  failed: FailedCheck[];
  remarks: PullRemark[];
  task: TeamTask;
  /** The session's folder holds what was pushed and nothing else. */
  as_pushed: boolean;
}

export interface CheckFailure extends FailedCheck {
  /** The end of its log; null for a check that keeps it elsewhere. */
  output: string | null;
}

/** A text file of the folder a session works in. */
export interface SessionFile {
  path: string;
  text: string;
  /** Only its beginning: it is too long to show. */
  truncated: boolean;
  /** What a change of it is saved against; null for one that cannot be changed as text, missing from an older daemon. */
  version?: string | null;
}

/** How far a session's worktree is from the branch it was cut from. */
export interface WorktreeStanding {
  branch: string;
  base: string;
  /** The base as git looks it up in the session's folder: a full ref, or a commit. An older daemon leaves it out. */
  base_ref?: string;
  /** Commits on its branch that the base does not have. */
  ahead: number;
  /** Set for the work on a team's task: it goes to the others for review and is not merged here (ADR 0058). */
  task?: string;
  /** All of that is on the task's branch on the remote already; left out for a session with no task. */
  sent?: boolean;
  /** Changes that are not committed yet. */
  dirty: boolean;
  /** Its folder is no longer there. */
  gone: boolean;
  /** The base is gone or git could not say: nothing may be taken for merged. An older daemon leaves it out. */
  unknown?: boolean;
}

// A folder this computer works in, as the daemon names it: an id to start a room in it again, and its name. A page
// never gets its path; the app on this computer does.
export interface DaemonProject {
  id: string;
  name: string;
  /** Only on the app's own socket (ADR 0022). */
  path?: string;
}

export interface StartedRoom {
  room: string;
  guest_link: string;
  host_link: string;
  /** The host's way in on this computer, the same whether the relay is on or off; `host_link` equals it while it is off. Empty or left out from an older host. */
  local_link?: string;
  folder: string;
  title: string | null;
  agent: string;
  /** The folder it works in; an older daemon leaves it out. */
  project?: DaemonProject;
  worktree?: SessionWorktree;
  /** Set when the room was taken over: how this computer's folder differs from the old host's. */
  notes?: string[];
  /** Hosted by a program on this computer that is not the daemon (a terminal): it can be opened, not ended from here. */
  external?: boolean;
  /** The organization a private room is listed under. */
  organization?: string;
}

export interface PickedFolder {
  folder: string;
  name: string;
  /** Only on the app's own socket: the whole path, symlinks resolved. */
  path?: string;
}

/** A repository as `gh repo list --json` names it. */
export interface GitHubRepo {
  nameWithOwner: string;
  description: string | null;
  isPrivate: boolean;
  updatedAt: string;
}

/** The person's repositories; empty when the `gh` CLI is missing (`gh: false`) or not signed in. */
export interface GitHubRepos {
  gh: boolean;
  signed_in: boolean;
  repos: GitHubRepo[];
}

/** A clone opened like a picked folder; `cloned` is false when it was already on this computer. */
export interface ClonedFolder extends PickedFolder {
  cloned: boolean;
}

// A saved session this computer keeps after its host stopped, which the person can pick up again.
/** A session of another coding agent on this computer, to continue in Plural. */
export interface ForeignSession {
  /** "claude-code:<id>" or "codex:<id>". */
  id: string;
  source: "claude-code" | "codex" | "pi";
  title: string;
  folder: string;
  project: DaemonProject;
  updated_at: string;
  /** The Plural session it was continued in already, if it was. */
  room: string | null;
}

export interface SavedSession {
  room: string;
  title: string;
  /** The first prompt in one line, which the title may say shorter; an older daemon leaves it out. */
  asked?: string;
  /** The folder's name only; the whole path is in `workspace` for the app on this computer. */
  folder: string | null;
  /** False when the folder it worked in is gone, so it cannot be continued here. */
  available: boolean;
  prompts: number;
  people: number;
  updated_at: string;
  /** Already running on this computer; continuing it opens it again. */
  running: boolean;
  /** Shown in a hub channel. An older daemon leaves it out, and cannot share a saved session. */
  shared?: boolean;
  /** The organization it was started in as a private session. */
  organization?: string | null;
  /** The folder it works in, when that folder is still there; an older daemon leaves it out. */
  project?: DaemonProject;
  worktree?: SessionWorktree;
  /** Only on the app's own socket: where it worked, who hosted it, when it began and what it was cut from. */
  workspace?: string | null;
  host_name?: string | null;
  created_at?: string;
  forked_from?: string | null;
  forked_before?: string | null;
}

export interface RoomOptions {
  /** The provider and model the person chose; the key is never sent, the daemon holds it. */
  agent?: AgentChoice;
  /** Stay off the relay until `setRoomRelay` opens the room to others. An older daemon ignores it and starts on the relay. */
  relayOnRequest?: boolean;
  /** A room that stays on this computer, with no relay: for the apps on this computer only. */
  local?: boolean;
  /** The hub channel to share the room in. Left out: the room is private and the hub never hears of it. */
  channel?: string;
  /** Who in the channel sees and may enter it. Left out: everyone in the organization. */
  audience?: "open" | "private" | "hidden";
  /** The organization a private room is listed under, on this computer only. */
  organization?: string;
  /** Work in a git worktree of its own, on a branch cut from what the folder has checked out. */
  worktree?: boolean;
}

export interface RemoteStatus {
  enabled: boolean;
  /** Whether the computer is on the relay right now. */
  connected: boolean;
  computer: string;
  devices: { key: string; name: string; added_at: string; expires_at: string | null; last_seen: string | null }[];
  // The whole path only for the apps on the computer itself.
  projects: { id: string; name: string; path?: string }[];
}

// The agent a computer runs, as the daemon reports it (`GET /v1/agent`). A client keeps no list of providers.

export interface AgentChoice {
  preset: string;
  model: string;
  baseUrl: string;
  contextWindow: string;
  fastModel: string;
  /** How hard the model thinks; left out or empty: the provider's own default. An older daemon does not know it. */
  effort?: string;
}

export type ReadinessState = "ready" | "needs_key" | "needs_install" | "needs_sdk" | "needs_sign_in" | "needs_server";

export interface Readiness {
  state: ReadinessState;
  detail: string;
  /** What to run in a terminal to fix it. */
  command: string | null;
}

export interface KeyFacts {
  set: boolean;
  source: "saved" | "environment" | null;
  /** Only for a saved key long enough to show its end safely. */
  last4: string | null;
}

export interface AgentProvider {
  id: string;
  label: string;
  provider: string;
  baseUrl: string;
  needsKey: boolean;
  editableUrl: boolean;
  contextWindow: boolean;
  models: string[];
  /** Those of `models` that came out in the last weeks. An older daemon leaves it out. */
  newModels?: string[];
  /** What `AgentChoice.effort` may be, weakest first. An older daemon leaves it out. */
  efforts?: string[];
  hint: string;
  connection: "api_key" | "oauth" | "local";
  keyEnv: string[];
  extra: string | null;
  tool: "claude" | "codex" | null;
  readiness: Readiness;
  key: KeyFacts;
  saved: AgentChoice | null;
}

export interface LocalServer {
  name: string;
  preset: string;
  baseUrl: string;
  models: string[];
}

// A command line agent this computer may have (`claude`, `codex`): whether it is installed and what installs it.
export interface AgentToolInfo {
  id: string;
  label: string;
  installed: boolean;
  command: string;
  canInstall: boolean;
  /** How to sign in, as a person reads it: a command, or what to do in its first run. */
  login: string;
  /** What a terminal on that computer runs to sign in. Absent from a daemon that predates it,
   * which can run a sign-in only for `claude` and `codex`. */
  signIn?: string;
}

export interface AgentCatalog {
  presets: AgentProvider[];
  current: AgentChoice;
  local: LocalServer[];
  tools: AgentToolInfo[];
}

/** The id of a command line agent the daemon lists in `AgentCatalog.tools`. */
export type AgentTool = string;

// The chat apps this computer can connect (`GET /v1/bridges`). A client keeps no list of services or of the fields
// each needs: this is the list.

export type BridgeState = "off" | "starting" | "running" | "failed" | "idle";

export interface BridgeField {
  id: string;
  label: string;
  secret: boolean;
  required: boolean;
  help: string;
  placeholder: string;
}

export interface BridgeOwner {
  id: string;
  name: string;
}

export interface BridgeLinks {
  /** Opens a private chat with the bot. With `autopair` it carries the pairing code: one tap makes the person its owner. */
  open: string;
  /** Adds the bot to a group or a server. */
  invite: string;
  autopair: boolean;
}

export interface BridgeProvider {
  id: string;
  label: string;
  summary: string;
  /** What to do in the service itself before the token exists. */
  steps: string[];
  fields: BridgeField[];
  configured: boolean;
  enabled: boolean;
  state: BridgeState;
  /** How people find the bot, once it is connected. */
  identity: string;
  error: string;
  /** Saved values, except secrets, which are never sent back. */
  values: Record<string, string>;
  /** The fields that have a value, secrets included. */
  set: string[];
  owners: BridgeOwner[];
  /** The code that makes a person the owner; null once someone is. */
  pairing: string | null;
  chats: number;
  links: BridgeLinks;
}
