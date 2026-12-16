// The whole set of emoji, for the picker. The data is large (about 430 kB of names and keywords),
// so it is fetched the first time a picker opens and not with the app.

export interface EmojiItem {
  /** The emoji itself. */
  native: string;
  name: string;
  /** Lower-case words to find it by: its name, its short code and its keywords. */
  words: string;
}

export interface EmojiGroup {
  id: string;
  items: EmojiItem[];
}

interface Raw {
  categories: { id: string; emojis: string[] }[];
  emojis: Record<string, { id: string; name: string; keywords: string[]; skins: { native: string }[] }>;
}

let loading: Promise<EmojiGroup[]> | null = null;

/** The groups in the order people expect: faces first, flags last. */
export function loadEmoji(): Promise<EmojiGroup[]> {
  loading ??= import("@emoji-mart/data").then(
    (module) => groupsOf((module.default ?? module) as unknown as Raw),
    (error: unknown) => {
      // Not kept: the next time a picker opens it is asked for again.
      loading = null;
      throw error;
    },
  );
  return loading;
}

export function groupsOf(raw: Raw): EmojiGroup[] {
  return raw.categories.map((category) => ({
    id: category.id,
    items: category.emojis.flatMap((id) => {
      const emoji = raw.emojis[id];
      const native = emoji?.skins[0]?.native;
      if (!emoji || !native) return [];
      return [{ native, name: emoji.name, words: [emoji.name, emoji.id, ...emoji.keywords].join(" ").toLowerCase() }];
    }),
  }));
}

/** Emoji whose words hold every word asked for, names that start with it first; at most `limit`. */
export function findEmoji(groups: readonly EmojiGroup[], query: string, limit = 60): EmojiItem[] {
  const asked = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (asked.length === 0) return [];
  const starts: EmojiItem[] = [];
  const holds: EmojiItem[] = [];
  for (const group of groups) {
    for (const item of group.items) {
      if (!asked.every((word) => item.words.includes(word))) continue;
      (item.name.toLowerCase().startsWith(asked[0]!) ? starts : holds).push(item);
    }
  }
  return [...starts, ...holds].slice(0, limit);
}

const RECENT_KEY = "plural.desktop.emoji.recent";
export const RECENT_MAX = 18;

export function recentEmoji(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** The emoji just used goes to the front; one already there moves, it is not listed twice. */
export function usedEmoji(emoji: string, before: readonly string[] = recentEmoji()): string[] {
  const now = [emoji, ...before.filter((item) => item !== emoji)].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(now));
  } catch {
    // Storage is full or off: the list is for this visit only.
  }
  return now;
}
