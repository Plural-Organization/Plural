// What the search shows for what was typed: every word must be found in a thing's name or in where it is.
export interface Searchable {
  group: string;
  label: string;
  hint?: string;
  /** Whose it is, matched by a word starting with @ (ADR 0040). */
  person?: string;
  /** The channel it is in, matched by a word starting with #. */
  channel?: string;
}

// shortcut: a group shows its first few matches and the person types more; page it if that is not enough.
const PER_GROUP = 8;

export function searchEntries<T extends Searchable>(entries: readonly T[], query: string): { group: string; items: T[] }[] {
  const all = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  // "@" and "#" alone are only being typed: they narrow nothing yet.
  const person = all.filter((word) => word.startsWith("@") && word.length > 1).map((word) => word.slice(1));
  const channel = all.filter((word) => word.startsWith("#") && word.length > 1).map((word) => word.slice(1));
  const words = all.filter((word) => !word.startsWith("@") && !word.startsWith("#"));
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const text = `${entry.label} ${entry.hint ?? ""} ${entry.person ?? ""}`.toLocaleLowerCase();
    if (!words.every((word) => text.includes(word))) continue;
    const owner = entry.person?.toLocaleLowerCase();
    if (person.length > 0 && (owner === undefined || !person.every((word) => owner.split(/\s+/).some((part) => part.startsWith(word))))) continue;
    const place = entry.channel?.toLocaleLowerCase();
    if (channel.length > 0 && (place === undefined || !channel.every((word) => place.startsWith(word)))) continue;
    const items = groups.get(entry.group) ?? [];
    if (items.length < PER_GROUP) groups.set(entry.group, [...items, entry]);
  }
  return [...groups].map(([group, items]) => ({ group, items }));
}
