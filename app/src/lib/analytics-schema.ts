// What the app may say about how it is used, and nothing else. Every event and every property is
// named here with the values it may take: no message text, code, file names, paths, commands,
// room ids or links can pass. The main process checks each event against this before sending it.
// Kept free of imports so its test runs on plain Node.

type Check = (value: unknown) => boolean;

const oneOf =
  (...values: string[]): Check =>
  (value) =>
    typeof value === "string" && values.includes(value);
const count: Check = (value) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000;
const yesNo: Check = (value) => typeof value === "boolean";
// An identifier the app itself defines (a setting's key, a provider preset), never free text.
const key: Check = (value) => typeof value === "string" && /^[a-z][a-zA-Z0-9_]{0,39}$/.test(value);
// A landing link's campaign tag: short and plain, so a link cannot carry anything else in.
const tag: Check = (value) => typeof value === "string" && /^[\w.-]{1,64}$/.test(value);
const version: Check = (value) => typeof value === "string" && /^\d+\.\d+\.\d+(-[0-9A-Za-z.]{1,20})?$/.test(value);

export const HEARD_FROM = ["x", "product_hunt", "hacker_news", "telegram", "github", "friend", "other"] as const;
export type HeardFrom = (typeof HEARD_FROM)[number];

export const ONBOARDING_STEPS = ["welcome", "engine", "account", "ai", "import", "done"] as const;

const ROLE = oneOf("host", "participant", "viewer");
const SECONDS: Check = (value) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 86_400;

/** The parts of the app that are counted when a person opens them. */
export const PLACES = ["changes", "people", "agent", "skills", "mcp", "agents", "rules", "plugins", "trace", "preview", "terminal", "board", "doc", "settings", "search", "notifications", "tasks", "files", "context"] as const;
export type Place = (typeof PLACES)[number];

/** What a person did in a session besides writing to the agent. */
export const SESSION_ACTIONS = [
  "chat_sent", "run_stopped", "prompt_unqueued", "proposal_answered", "guest_admitted", "guest_refused", "access_answered", "question_answered", "session_forked", "files_restored",
  "context_compacted", "command_run", "colleague_asked", "helper_set", "handover_offered", "briefing_asked", "preview_shared", "board_opened", "mcp_added", "skill_installed", "plugin_created", "agent_created", "rule_added",
] as const;
export type SessionAction = (typeof SESSION_ACTIONS)[number];

export const MODES = ["default", "accept_edits", "sandbox", "plan", "auto", "danger"] as const;
export const DECISIONS = ["once", "always", "reject", "block", "read", "write"] as const;

/** What a person did in an organization, by its part. */
export const TEAM_ACTIONS = {
  organization: ["created", "joined", "invited", "channel_created", "room_asked", "checkout_opened"],
  chat: ["message_sent", "topic_created", "reacted", "direct_opened"],
  context: ["page_created", "page_edited"],
  tasks: ["created", "edited", "file_added", "events_on", "sent_for_review", "remarked", "open", "offer", "decline", "take", "give_back", "review", "ask_review", "reviewed", "resume", "hand_over", "keep", "take_over", "untake", "done", "drop", "reopen", "move", "archive", "restore"],
  files: ["added", "version_added", "note_added"],
  inbox: ["sent", "snooze", "accept", "answer", "decline", "pass_on", "done", "withdraw"],
  tools: ["connector_added", "skill_added"],
} as const satisfies Record<string, readonly string[]>;
export type TeamArea = keyof typeof TEAM_ACTIONS;

export const GIT_ACTIONS = ["commit", "push", "pull", "branch_created", "branch_switched", "stashed", "commit_undone", "conflict_resolved"] as const;
export type GitAction = (typeof GIT_ACTIONS)[number];

/** Each event, its properties, and whether a property may be left out (a trailing "?"). */
export const EVENTS = {
  app_first_run: { version, platform: oneOf("desktop", "browser"), "os?": oneOf("darwin", "win32", "linux"), "arch?": oneOf("arm64", "x64", "ia32"), "heard_from?": oneOf(...HEARD_FROM) },
  app_opened: { version, entry: oneOf("desktop", "direct", "room_link", "team_invite", "device_link"), "utm_source?": tag, "utm_medium?": tag, "utm_campaign?": tag },
  onboarding_step_completed: { step: oneOf(...ONBOARDING_STEPS) },
  agent_configured: { provider: key, model_family: key },
  session_started: { share: oneOf("local", "relay"), resumed: yesNo },
  app_active: {},
  prompt_sent: { role: ROLE, people: count, "files?": count, "model_family?": key, "mode?": oneOf(...MODES) },
  agent_replied: {},
  agent_run_ended: { result: oneOf("stop", "aborted", "error", "limit"), model_family: key, people: count, "seconds?": SECONDS },
  approval_answered: { decision: oneOf(...DECISIONS), role: ROLE },
  mode_changed: { mode: oneOf(...MODES) },
  session_action: { action: oneOf(...SESSION_ACTIONS), role: ROLE },
  team_action: { area: oneOf(...Object.keys(TEAM_ACTIONS)), action: oneOf(...Object.values(TEAM_ACTIONS).flat()) },
  place_opened: { place: oneOf(...PLACES) },
  git_used: { action: oneOf(...GIT_ACTIONS) },
  app_problem: { kind: oneOf("view", "hub", "other") },
  invite_created: { role: ROLE },
  guest_joined: { people: count },
  guest_prompted: { people: count },
  sign_in_started: {},
  computer_linked: { approved: yesNo },
  room_joined: { role: ROLE, via: oneOf("link") },
  mission_control_opened: {},
  quick_prompt_used: {},
  voice_used: { engine: oneOf("apple", "whisper") },
  settings_changed: { setting: key },
} satisfies Record<string, Record<string, Check>>;

export type EventName = keyof typeof EVENTS;

/**
 * What the notice asks about. 1: which features are used. 2 (from the release after 0.4.15): also how long the agent works and whether
 * something failed. A yes to an earlier one still holds for what it asked about, and nothing more.
 */
export const TERMS = 2;
const SINCE: Partial<Record<EventName, number>> = { agent_run_ended: 2, app_problem: 2 };

/** Whether a yes given to `terms` covers this event. */
export const covered = (name: EventName, terms: number): boolean => (SINCE[name] ?? 1) <= terms;

/** The events the page may ask for; the rest only the main process sends, from what it saw itself. */
export const FROM_PAGE: ReadonlySet<EventName> = new Set<EventName>([
  "onboarding_step_completed",
  "app_active",
  "prompt_sent",
  "agent_replied",
  "agent_run_ended",
  "approval_answered",
  "mode_changed",
  "session_action",
  "team_action",
  "place_opened",
  "app_problem",
  "invite_created",
  "guest_joined",
  "guest_prompted",
  "room_joined",
  "mission_control_opened",
  "quick_prompt_used",
  "settings_changed",
]);

export function isEventName(name: unknown): name is EventName {
  return typeof name === "string" && Object.prototype.hasOwnProperty.call(EVENTS, name);
}

/**
 * The properties of an event as they may be sent, or null when anything is off: an unknown name, a
 * property the event does not have, a missing one, or a value outside what it allows.
 */
export function validate(name: unknown, properties: unknown): { name: EventName; properties: Record<string, string | number | boolean> } | null {
  if (!isEventName(name)) return null;
  const props = properties ?? {};
  if (typeof props !== "object" || Array.isArray(props)) return null;
  const schema = EVENTS[name] as Record<string, Check>;
  const given = props as Record<string, unknown>;
  const out: Record<string, string | number | boolean> = {};
  for (const [field, check] of Object.entries(schema)) {
    const optional = field.endsWith("?");
    const bare = optional ? field.slice(0, -1) : field;
    const value = given[bare];
    if (value === undefined || value === null) {
      if (optional) continue;
      return null;
    }
    if (!check(value)) return null;
    out[bare] = value as string | number | boolean;
  }
  const allowed = new Set(Object.keys(schema).map((field) => field.replace(/\?$/, "")));
  if (Object.keys(given).some((field) => !allowed.has(field))) return null;
  return { name, properties: out };
}

/** A model's family in a word ("claude", "gpt"), never its full name, which may be a local file. */
export function modelFamily(model: string | null | undefined): string {
  const name = (model ?? "").toLowerCase();
  if (name === "") return "default";
  const families: [RegExp, string][] = [
    [/claude|opus|sonnet|haiku/, "claude"],
    [/gpt|^o\d|codex/, "gpt"],
    [/gemini|gemma/, "gemini"],
    [/llama/, "llama"],
    [/qwen/, "qwen"],
    [/deepseek/, "deepseek"],
    [/mistral|mixtral|codestral|devstral/, "mistral"],
    [/grok/, "grok"],
    [/kimi|moonshot/, "kimi"],
    [/glm|zai/, "glm"],
    [/minimax/, "minimax"],
  ];
  return families.find(([pattern]) => pattern.test(name))?.[1] ?? "other";
}

/** A provider preset's id as the engine names it, or "other" for anything that does not look like one. */
export function providerKey(provider: string): string {
  return /^[a-z][a-z0-9_]{0,39}$/.test(provider) ? provider : "other";
}
