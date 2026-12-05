import type { Role } from "@plural/client";
import type { BridgeApp, BridgeState } from "./bridges";
import type { Keys } from "@plural/engine/credentials";
import { isAgentCli, presetOf, presets, type AgentChoice, type PresetId } from "@plural/engine/presets";
import type { Settings } from "@plural/engine/settings";
import type { UpdateState } from "./update";
import { relayProblem, type ShareMode } from "@plural/engine/share";
import { THEMES, THEME_NAMES } from "@plural/engine/theme";

export type Tab = "model" | "session" | "appearance" | "apps";

export const TABS: { id: Tab; label: string }[] = [
  { id: "model", label: "Model" },
  { id: "session", label: "Session" },
  { id: "appearance", label: "Appearance" },
  { id: "apps", label: "Chat apps" },
];

export type RowKind = "choice" | "toggle" | "text" | "secret" | "action" | "radio" | "swatch" | "note" | "header";

export interface Row {
  id: string;
  kind: RowKind;
  label: string;
  value: string;
  hint: string;
  enabled: boolean;
  description?: string;
  selected?: boolean;
  colors?: string[];
}

export interface ModelState {
  settings: Settings;
  choice: AgentChoice;
  keys: Keys;
  mode: "open" | "review";
  /** Whether the agent answers only @plrl or every message; a host without the setting answers every one. */
  replies?: "mention" | "all";
  admission?: "approve" | "open";
  role: Role | undefined;
  canConfigure: boolean;
  oauthLoggedIn?: boolean;
  update?: UpdateState | null;
  version?: string;
  /** The chat apps the host offers; null while they are being read. */
  apps?: BridgeApp[] | null;
  appsError?: string | null;
  /** What is typed and not saved yet, by `<app>:<field>`. */
  drafts?: Record<string, string>;
}

export function updateRows(update: UpdateState | null | undefined, current?: string): Row[] {
  if (!update) {
    return [];
  }
  const jump = current ? `${current} → ${update.version}` : update.version;
  const hint = {
    ready: "enter installs it in the background, then start plural again to use it",
    installing: "downloading and installing, this takes a moment",
    installed: "installed, quit and start plural again to use it",
    failed: `the installer exited with code ${update.phase === "failed" ? update.code : 0}, press enter to try again or run plural update`,
  }[update.phase];
  const label = {
    ready: `● New version available: ${jump} · install now`,
    installing: `↻ updating ${jump}…`,
    installed: `✓ ${update.version} installed · restart plural`,
    failed: `✕ update to ${update.version} failed`,
  }[update.phase];
  return [{ id: "update", kind: "action", label, value: "", hint, enabled: update.phase === "ready" || update.phase === "failed" }];
}

export function maskKey(key: string): string {
  if (key === "") {
    return "not set";
  }
  return key.length <= 8 ? "•".repeat(key.length) : `${"•".repeat(Math.min(key.length - 4, 16))}${key.slice(-4)}`;
}

function header(id: string, label: string): Row {
  return { id: `h-${id}`, kind: "header", label, value: "", hint: "", enabled: false };
}

export function landing(list: readonly Row[], from: number, direction: 1 | -1 = 1): number {
  const count = list.length;
  for (let step = 0; step < count; step += 1) {
    const at = (((from + step * direction) % count) + count) % count;
    if (list[at]?.kind !== "header") {
      return at;
    }
  }
  return 0;
}

function toggle(id: string, label: string, value: boolean, hint: string, enabled = true): Row {
  return { id, kind: "toggle", label, value: value ? "on" : "off", hint, enabled };
}

export function modelRows(state: ModelState): Row[] {
  const { choice, settings, keys } = state;
  if (!state.canConfigure) {
    return [
      {
        id: "owned",
        kind: "note",
        label: "The agent belongs to the host",
        value: "",
        hint: "only the host chooses the model and holds its credentials",
        enabled: false,
      },
    ];
  }
  const preset = presetOf(choice.preset);
  const rows: Row[] = [
    header("agent", "Agent"),
    {
      id: "preset",
      kind: "choice",
      label: "Provider",
      value: preset.label,
      hint: `enter browses every provider and sets one up · ← → next one · ${preset.hint}`,
      enabled: true,
    },
  ];
  const credentials = preset.needsKey || choice.preset === "custom" || choice.preset === "anthropic_oauth" || choice.preset === "claude_code" || choice.preset === "codex_cli" || isAgentCli(preset.provider);
  if (credentials) {
    rows.push(header("credentials", "Account"));
  }
  if (preset.needsKey || choice.preset === "custom") {
    rows.push({
      id: "key",
      kind: "secret",
      label: preset.needsKey ? "API key" : "API key (optional)",
      value: maskKey(keys[choice.preset] ?? ""),
      hint: "enter to type or paste, it stays on this machine and goes only to your own host",
      enabled: true,
    });
  }
  if (choice.preset === "anthropic_oauth") {
    rows.push({
      id: "oauth-login", kind: "action", label: state.oauthLoggedIn ? "Sign in again" : "Sign in with Claude",
      value: state.oauthLoggedIn ? "connected" : "", hint: "open Claude in your browser; paste the code shown after sign in",
      enabled: true,
    });
    if (state.oauthLoggedIn) {
      rows.push({ id: "oauth-logout", kind: "action", label: "Sign out", value: "", hint: "remove the saved Claude login from this machine", enabled: true });
    }
  }
  if (choice.preset === "claude_code") {
    rows.push({
      id: "claude-code-login", kind: "note", label: "Login: run claude auth login in a terminal",
      value: "", hint: "Claude Code uses its own saved sign-in", enabled: false,
    });
  }
  if (choice.preset === "codex_cli") {
    rows.push({
      id: "codex-cli-login", kind: "note", label: "Install: npm install -g @openai/codex",
      value: "", hint: "install on the host, then run codex login; Save checks both before switching", enabled: false,
    });
  }
  if (isAgentCli(preset.provider)) {
    rows.push({
      id: "agent-cli-login", kind: "note", label: `Sign in: ${preset.hint.match(/\(([^)]*)\)$/)?.[1] ?? "with the CLI on the host"}`,
      value: "", hint: "install it on the host and sign in once; leave the model empty for its default", enabled: false,
    });
  }
  if (preset.provider !== "fake") {
    rows.push(header("model", "Model"));
    rows.push({
      id: "model",
      kind: preset.models.length > 0 ? "choice" : "text",
      label: "Model",
      value: choice.model || preset.models[0] || "not set",
      hint: preset.id === "azure"
        ? "enter the Azure deployment name"
        : preset.models.length > 0 ? `← → choose a model (${preset.models.length} options); press e to type another ID` : "enter to type the model id",
      enabled: true,
    });
  }
  if (preset.provider !== "fake") {
    const fast = choice.fastModel ?? "";
    rows.push({
      id: "fast",
      kind: "choice",
      label: "Fast model",
      value: fast === "" ? "auto" : fast,
      hint:
        fast === ""
          ? "← → choose · auto picks a cheaper model you can reach for summaries and sub-agents"
          : fast === "off"
            ? "← → choose · off keeps summaries and sub-agents on the main model"
            : "← → choose · summaries and sub-agents run on this model",
      enabled: true,
    });
  }
  if (preset.editableUrl) {
    rows.push({
      id: "url",
      kind: "text",
      label: "Endpoint",
      value: choice.baseUrl || preset.baseUrl || "not set",
      hint: preset.id === "azure"
        ? "Azure resource URL ending in /openai/v1/"
        : preset.id === "amazon_bedrock"
          ? "Bedrock runtime URL for your region, ending in /openai/v1"
          : "the address of an OpenAI-compatible server, for example http://127.0.0.1:11434/v1",
      enabled: true,
    });
  }
  if (preset.contextWindow) {
    rows.push({
      id: "window",
      kind: "text",
      label: "Context window",
      value: choice.contextWindow || "default (128000)",
      hint: "tokens the server really accepts, so long chats are summarised in time",
      enabled: true,
    });
  }
  if (preset.needsKey || choice.preset === "custom") {
    rows.splice(
      rows.findIndex((row) => row.id === "key") + 1,
      0,
      toggle("remember", "Remember the key", settings.rememberKey, "keep it in ~/.plural/credentials.json, readable only by you"),
    );
  }
  rows.push(header("actions", "Apply"));
  rows.push({ id: "test", kind: "action", label: "Test connection", value: "", hint: "send a short real request and see if the model answers", enabled: preset.provider !== "fake" });
  rows.push({ id: "save", kind: "action", label: "Save and use", value: "", hint: "switch the agent now, the conversation is kept", enabled: true });
  return rows;
}

const SHARING: { mode: ShareMode; label: string; description: string }[] = [
  { mode: "local", label: "This machine", description: "only you. Invite links work on this computer, good for trying things out" },
  { mode: "network", label: "Same network", description: "teammates on your Wi-Fi, office network or VPN join with a link that carries your network address" },
  { mode: "relay", label: "Over the internet", description: "through a relay server, so nobody needs an open port. The Plural relay unless you set your own address" },
];

function replyRow(state: ModelState, host: boolean): Row {
  const mention = state.replies === "mention";
  return {
    id: "replies",
    kind: "choice",
    label: "Agent answers",
    value: mention ? "only @plrl" : "every message",
    hint: !host
      ? "only the host chooses when the agent answers"
      : mention
        ? "plain messages are chat the agent reads; it answers @plrl"
        : "every message is a prompt; /team writes to people only",
    enabled: host,
  };
}

function joiningRows(state: ModelState, host: boolean): Row[] {
  const admission = state.admission ?? "approve";
  const hint = host ? "applies to the next person who uses the room link" : "only the host chooses who may join";
  return [
    { id: "joining-title", kind: "note", label: "People who use the room link", value: "", hint: "/invite copies it, it never expires", enabled: false },
    {
      id: "join-approve",
      kind: "radio",
      label: "I let each person in",
      value: "",
      description: "they wait until you answer, and you choose whether they take part or only watch",
      hint,
      selected: admission === "approve",
      enabled: host,
    },
    {
      id: "join-open",
      kind: "radio",
      label: "Anyone with the link joins at once",
      value: "",
      description: "for a team you trust: the link is as good as a password, so keep it private",
      hint,
      selected: admission === "open",
      enabled: host,
    },
  ];
}

function shareRows(state: ModelState, host: boolean): Row[] {
  const rows: Row[] = [
    { id: "share-title", kind: "note", label: "Who can join", value: "", hint: "how the invite link reaches your teammates", enabled: false },
    ...SHARING.map(
    (entry): Row => ({
      id: `share-${entry.mode}`,
      kind: "radio",
      label: entry.label,
      value: "",
      description: entry.description,
      hint: host ? "takes effect the next time you start plural" : "only the host chooses how the room is shared",
      selected: state.settings.share === entry.mode,
      enabled: host,
    }),
    ),
  ];
  if (state.settings.share === "relay") {
    const problem = state.settings.relayUrl === "" ? null : relayProblem(state.settings.relayUrl);
    rows.push({
      id: "relay",
      kind: "text",
      label: "Relay address",
      value: state.settings.relayUrl || "the Plural relay",
      hint: problem ?? "leave empty for the Plural relay, or your own such as wss://relay.example.com, see docs/self-hosting.md",
      enabled: host,
    });
  }
  return rows;
}

export function sessionRows(state: ModelState): Row[] {
  const host = state.role === "host";
  const viewer = state.role === "viewer";
  return [
    {
      id: "mode-open",
      kind: "radio",
      label: "Open",
      value: "",
      description: "everyone in the room prompts the agent directly. Tool calls still wait for you",
      hint: host ? "best for a team that trusts each other" : "only the host can change this",
      selected: state.mode === "open",
      enabled: host,
    },
    {
      id: "mode-review",
      kind: "radio",
      label: "Host approves",
      value: "",
      description: "participants propose, you approve, edit or reject every prompt first",
      hint: host ? "the most careful mode" : "only the host can change this",
      selected: state.mode === "review",
      enabled: host,
    },
    replyRow(state, host),
    ...joiningRows(state, host),
    ...shareRows(state, host),
    toggle("typing", "Show my typing", state.settings.announceTyping, "let others see when you are writing", !viewer),
    toggle("mention-bell", "Bell on mentions", state.settings.mentionBell, "play a sound when someone tags you or writes to you privately", !viewer),
    toggle("bell", "Bell on requests", state.settings.bell, "play a sound when something needs the host", host),
    toggle("join-bell", "Bell on joins", state.settings.joinBell, "play a sound when someone joins your room", host),
  ];
}

const APP_STATE: Record<BridgeState, string> = {
  running: "● connected",
  starting: "◌ connecting",
  failed: "✕ failed",
  idle: "◌ waiting to start",
  off: "○ off",
};

// The draft of one field, or what is saved when nothing is typed.
export const draftKey = (app: string, field: string): string => `${app}:${field}`;

// Chat apps: one block per service the host offers. Everything here is data from the host.
export function appsRows(state: ModelState): Row[] {
  if (state.appsError) {
    return [{ id: "apps-error", kind: "note", label: state.appsError, value: "", hint: "", enabled: false }];
  }
  if (!state.apps) {
    return [{ id: "apps-wait", kind: "note", label: "reading the chat apps on this computer…", value: "", hint: "", enabled: false }];
  }
  const drafts = state.drafts ?? {};
  const rows: Row[] = [
    { id: "apps-title", kind: "note", label: "Talk to a session from a chat: mention the bot, then send /link in the chat to pick one.", value: "", hint: "", enabled: false },
  ];
  for (const app of state.apps) {
    const shown = app.configured && !app.enabled ? "off" : app.state;
    const bot = shown === "running" && app.identity ? ` ${app.identity}` : "";
    rows.push(header(app.id, `${app.label} · ${APP_STATE[shown]}${bot}`));
    if (shown === "failed" && app.error) {
      rows.push({ id: `app:${app.id}:error`, kind: "note", label: `✕ ${app.error}`, value: "", hint: "", enabled: false });
    }
    if (!app.configured) {
      app.steps.forEach((step, at) => rows.push({ id: `app:${app.id}:step${at}`, kind: "note", label: `${at + 1}. ${step}`, value: "", hint: "", enabled: false }));
    }
    let ready = true;
    for (const field of app.fields) {
      const typed = drafts[draftKey(app.id, field.id)];
      const saved = app.set.includes(field.id);
      if (field.required && typed === undefined && !saved) {
        ready = false;
      }
      if (field.required && typed === "" && !saved) {
        ready = false;
      }
      const value = field.secret
        ? typed !== undefined && typed !== ""
          ? maskKey(typed)
          : saved
            ? "saved"
            : "not set"
        : (typed ?? app.values[field.id] ?? "") || "default";
      rows.push({
        id: `app:${app.id}:field:${field.id}`,
        kind: field.secret ? "secret" : "text",
        label: field.label,
        value,
        hint: field.secret && saved ? "a new value replaces the saved one; it is never shown again" : field.help,
        enabled: true,
      });
    }
    const hasDrafts = app.fields.some((field) => drafts[draftKey(app.id, field.id)] !== undefined);
    rows.push({ id: `app:${app.id}:save`, kind: "action", label: app.configured ? "Save" : "Save and connect", value: "", hint: ready ? "saved on this computer; it connects at once" : "fill in what is required first", enabled: ready && (hasDrafts || !app.configured) });
    rows.push({ id: `app:${app.id}:test`, kind: "action", label: "Test", value: "", hint: "connect once and say who the bot is; nothing is saved", enabled: ready });
    if (app.configured) {
      rows.push({ id: `app:${app.id}:toggle`, kind: "action", label: app.enabled ? "Turn off" : "Turn on", value: "", hint: "the settings stay", enabled: true });
      const owners = app.owners.length === 0 ? "nobody yet" : app.owners.map((owner) => owner.name || owner.id).join(", ");
      rows.push({ id: `app:${app.id}:owners`, kind: "note", label: `owners: ${owners}`, value: "", hint: "", enabled: false });
      if (app.pairing) {
        const bot = app.identity || "the bot";
        const label = app.links.autopair && app.links.open ? `open ${app.links.open} and press Start` : `send /pair ${app.pairing} to ${bot} in a private chat${app.links.open ? ` (${app.links.open})` : ""}`;
        rows.push({ id: `app:${app.id}:pair`, kind: "note", label, value: "", hint: "", enabled: false });
      } else {
        rows.push({ id: `app:${app.id}:renew`, kind: "action", label: "Add another owner", value: "", hint: "shows a new pairing code", enabled: true });
      }
      if (app.links.invite) {
        rows.push({ id: `app:${app.id}:invite`, kind: "note", label: `add it to a group or server: ${app.links.invite}`, value: "", hint: "", enabled: false });
      }
      rows.push({ id: `app:${app.id}:remove`, kind: "action", label: "Remove", value: "", hint: "forgets the token and settings", enabled: true });
    }
  }
  return rows;
}

export function appearanceRows(state: ModelState): Row[] {
  const themes = THEME_NAMES.map((name): Row => {
    const colors = THEMES[name].colors;
    return {
      id: `theme:${name}`,
      kind: "swatch",
      label: THEMES[name].label,
      value: "",
      hint: "colours of the whole interface",
      selected: state.settings.theme === name,
      enabled: true,
      colors: [colors.accent, colors.ok, colors.warn, colors.danger, colors.info, colors.code],
    };
  });
  return [
    ...themes,
    toggle("panel", "Side panel", state.settings.panel, "participants, queue and approvals (ctrl+b)"),
    toggle("copy", "Copy on select", state.settings.copyOnSelect, "selecting text puts it on the clipboard"),
    { id: "reply", kind: "action", label: "Copy the last reply", value: "", hint: "put the agent's last answer on the clipboard", enabled: true },
    { id: "invite", kind: "action", label: "Copy the room link", value: "", hint: "the permanent link, you let people in", enabled: state.role === "host" },
  ];
}

export function rowsFor(tab: Tab, state: ModelState): Row[] {
  return [...updateRows(state.update, state.version), ...tabRows(tab, state)];
}

function tabRows(tab: Tab, state: ModelState): Row[] {
  switch (tab) {
    case "model":
      return modelRows(state);
    case "session":
      return sessionRows(state);
    case "apps":
      return appsRows(state);
    case "appearance":
      return appearanceRows(state);
  }
}

export function nextPreset(current: AgentChoice["preset"], direction: 1 | -1): AgentChoice["preset"] {
  const all = presets();
  const index = all.findIndex((preset) => preset.id === current);
  return (all[(index + direction + all.length) % all.length] ?? all[0]!).id;
}

export type ConnectionType = "oauth" | "api_key" | "local";

export function nextConnection(current: AgentChoice["preset"], direction: 1 | -1): AgentChoice["preset"] {
  const groups: ConnectionType[] = ["oauth", "api_key", "local"];
  const currentGroup = presetOf(current).connection;
  const currentIndex = groups.indexOf(currentGroup);
  for (let offset = 1; offset <= groups.length; offset++) {
    const group = groups[(currentIndex + direction * offset + groups.length * 2) % groups.length]!;
    const candidate = presets().find((preset) => preset.connection === group);
    if (candidate) return candidate.id;
  }
  return current;
}

export function nextPresetInConnection(current: AgentChoice["preset"], direction: 1 | -1): AgentChoice["preset"] {
  const choices = presets().filter((preset) => preset.connection === presetOf(current).connection);
  const index = choices.findIndex((preset) => preset.id === current);
  return choices[(index + direction + choices.length) % choices.length]!.id;
}

export function fastOptions(choice: AgentChoice): string[] {
  return ["", "off", ...presetOf(choice.preset).models.filter((model) => model !== (choice.model || presetOf(choice.preset).models[0]))];
}

export function nextFast(choice: AgentChoice, direction: 1 | -1): string {
  const options = fastOptions(choice);
  const index = Math.max(0, options.indexOf(choice.fastModel ?? ""));
  return options[(index + direction + options.length) % options.length] as string;
}

export function nextModel(choice: AgentChoice, direction: 1 | -1): string {
  const models = presetOf(choice.preset).models;
  if (models.length === 0) {
    return choice.model;
  }
  const index = models.indexOf(choice.model);
  return models[(index === -1 ? (direction === 1 ? 0 : models.length - 1) : (index + direction + models.length) % models.length)] as string;
}

export function switchPreset(
  choice: AgentChoice,
  saved: Partial<Record<PresetId, AgentChoice>>,
  direction: 1 | -1,
  withinConnection = false,
): { choice: AgentChoice; saved: Partial<Record<PresetId, AgentChoice>> } {
  const preset = withinConnection
    ? nextPresetInConnection(choice.preset, direction)
    : nextPreset(choice.preset, direction);
  const nextSaved = { ...saved, [choice.preset]: choice };
  return {
    choice: nextSaved[preset] ?? { preset, model: presetOf(preset).models[0] ?? "", baseUrl: "", contextWindow: "" },
    saved: nextSaved,
  };
}

export function switchConnection(
  choice: AgentChoice,
  saved: Partial<Record<PresetId, AgentChoice>>,
  direction: 1 | -1,
): { choice: AgentChoice; saved: Partial<Record<PresetId, AgentChoice>> } {
  const preset = nextConnection(choice.preset, direction);
  return {
    choice: saved[preset] ?? { preset, model: presetOf(preset).models[0] ?? "", baseUrl: "", contextWindow: "" },
    saved: { ...saved, [choice.preset]: choice },
  };
}

export function friendlyError(text: string): string {
  const status = /\b([45]\d\d)\b/.exec(text)?.[1];
  const message = /'message': '([^']+)'/.exec(text)?.[1] ?? /"message": "([^"]+)"/.exec(text)?.[1];
  if (status === "401" || status === "403") {
    return `the key was refused (${status})${message ? `: ${message}` : ""}`;
  }
  if (message) {
    return status ? `${status}: ${message}` : message;
  }
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}
