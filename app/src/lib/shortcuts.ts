// The app's keyboard shortcuts: what each does, its keys as they come, and how keys are read, checked and
// written. Keys are kept as "Mod+Shift+M"; Mod is ⌘ on a Mac and Ctrl elsewhere. Which keys the person
// chose is in state/shortcuts.ts.
export type Action = "quick-prompt" | "search" | "new-session" | "join-session" | "mission" | "back" | "forward" | "sidebar" | "details" | "board" | "preview" | "terminal" | "voice";

export const SHORTCUTS: Record<Action, { label: string; keys: string }> = {
  "quick-prompt": { label: "Quick prompt", keys: "Alt+Space" },
  search: { label: "Search", keys: "Mod+K" },
  "new-session": { label: "New session", keys: "Mod+N" },
  "join-session": { label: "Join a session", keys: "Mod+J" },
  mission: { label: "Mission control", keys: "Mod+Shift+M" },
  back: { label: "Back", keys: "Mod+[" },
  forward: { label: "Forward", keys: "Mod+]" },
  sidebar: { label: "Show or hide the sidebar", keys: "Mod+B" },
  details: { label: "Session details", keys: "Mod+I" },
  board: { label: "Board", keys: "Mod+Shift+B" },
  preview: { label: "Preview", keys: "Mod+Shift+P" },
  // ⌃` on a Mac too: ⌘` goes through the windows there.
  terminal: { label: "Terminal", keys: "Ctrl+`" },
  voice: { label: "Voice", keys: "Mod+Shift+V" },
};

export const ACTIONS = Object.keys(SHORTCUTS) as Action[];

/** The keys an action comes with, as `pressed` writes them: away from a Mac Control is Mod. */
export function defaultKeys(action: Action, mac: boolean): string {
  const { keys } = SHORTCUTS[action];
  return mac ? keys : keys.replace(/^Ctrl\+/, "Mod+");
}

type Press = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

const PUNCTUATION: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
};

/** The character typed, or the key's place on the keyboard for a layout that types no Latin one there. */
function keyOf(event: Press): string | null {
  if (/^[a-z]$/i.test(event.key)) return event.key.toUpperCase();
  if (/^F([1-9]|1\d|2[0-4])$/.test(event.key)) return event.key;
  // By its place: layouts put ё, ^ or a bracket there.
  if (event.code === "Backquote") return "`";
  if (!event.shiftKey && Object.values(PUNCTUATION).includes(event.key)) return event.key;
  if (event.code === "Space") return "Space";
  return /^(?:Key([A-Z])|Digit(\d))$/.exec(event.code)?.slice(1).find(Boolean) ?? PUNCTUATION[event.code] ?? null;
}

/** The letter a bare key stands for in any layout: a press of "y" types "н" on a Russian one. */
export const letterOf = (event: Press): string => (event.shiftKey ? null : keyOf(event)?.toLowerCase()) ?? event.key;

/** The keys pressed, or null while only modifiers are down or the key cannot be in a shortcut. */
export function pressed(event: Press, mac: boolean): string | null {
  const key = keyOf(event);
  // The Windows key belongs to the system.
  if (key === null || (!mac && event.metaKey)) return null;
  const mod = mac ? event.metaKey : event.ctrlKey;
  return [mod && "Mod", mac && event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", key].filter(Boolean).join("+");
}

const MAC: Record<string, string> = { Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" };

/** "⌘⇧M" on a Mac, "Ctrl+Shift+M" elsewhere. */
export function keysText(keys: string, mac: boolean): string {
  const parts = keys.split("+");
  return mac ? parts.map((part) => MAC[part] ?? part).join("") : parts.map((part) => (part === "Mod" ? "Ctrl" : part)).join("+");
}

// Editing text, the window's own menu, zoom, and the organizations by number.
const RESERVED = /^(Mod\+[ACHMQRVWXYZ\d=-]|Mod\+Shift\+[RZ=]|Mod\+Alt\+I|Alt\+F4|F11)$/;

export type Refusal = { why: "modifier" } | { why: "reserved" } | { why: "used"; by: Action };

/** Why `keys` cannot be `action`'s; null when they can. */
export function refusal(keys: string, action: Action, current: Record<Action, string>): Refusal | null {
  if (!/^(Mod|Ctrl|Alt)\+/.test(keys) && !/^(Shift\+)?F\d+$/.test(keys)) return { why: "modifier" };
  if (RESERVED.test(keys)) return { why: "reserved" };
  const by = ACTIONS.find((other) => other !== action && current[other] === keys);
  return by === undefined ? null : { why: "used", by };
}
