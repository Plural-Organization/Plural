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

export const ONBOARDING_STEPS = ["welcome", "fork", "engine", "account", "ai", "try", "map", "team", "live", "create", "invite", "plan", "done"] as const;

const ROLE = oneOf("host", "participant", "viewer");

/** Each event, its properties, and whether a property may be left out (a trailing "?"). */
export const EVENTS = {
  app_first_run: { version, platform: oneOf("desktop", "browser"), "os?": oneOf("darwin", "win32", "linux"), "arch?": oneOf("arm64", "x64", "ia32"), "heard_from?": oneOf(...HEARD_FROM) },
  app_opened: { version, entry: oneOf("desktop", "direct", "room_link", "team_invite", "device_link"), "utm_source?": tag, "utm_medium?": tag, "utm_campaign?": tag },
  onboarding_step_completed: { step: oneOf(...ONBOARDING_STEPS) },
  agent_configured: { provider: key, model_family: key },
  session_started: { share: oneOf("local", "relay"), resumed: yesNo },
  prompt_sent: { role: ROLE, people: count },
  agent_replied: {},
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

/** The events the page may ask for; the rest only the main process sends, from what it saw itself. */
export const FROM_PAGE: ReadonlySet<EventName> = new Set<EventName>([
  "onboarding_step_completed",
  "prompt_sent",
  "agent_replied",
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
