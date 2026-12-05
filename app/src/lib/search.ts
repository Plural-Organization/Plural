// What the search shows for what was typed: every word must be found in a thing's name or in where it is.
export interface Searchable {
  group: string;
  label: string;
  hint?: string;
}

// shortcut: a group shows its first few matches and the person types more; page it if that is not enough.
const PER_GROUP = 8;

export function searchEntries<T extends Searchable>(entries: readonly T[], query: string): { group: string; items: T[] }[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const text = `${entry.label} ${entry.hint ?? ""}`.toLocaleLowerCase();
    if (!words.every((word) => text.includes(word))) continue;
    const items = groups.get(entry.group) ?? [];
    if (items.length < PER_GROUP) groups.set(entry.group, [...items, entry]);
  }
  return [...groups].map(([group, items]) => ({ group, items }));
}
