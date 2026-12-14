// Other agents' sessions by the folder they worked in, as the app's folder lists name it.
import type { ForeignSession } from "@plural/client";
import { canonicalFolder } from "~/state/rooms";

/** The folder a session continues in, as the app's folder lists name it; null when this socket is not told. */
export const foreignFolder = (item: ForeignSession): string | null => (item.project.path === undefined ? null : canonicalFolder(item.project.path));

/** One folder's sessions, newest first; the folders by their newest session, `first` before the rest. */
export function groupByFolder(items: readonly ForeignSession[], first: string | null): { folder: string; items: ForeignSession[] }[] {
  const groups = new Map<string, ForeignSession[]>();
  for (const item of [...items].sort((x, y) => y.updated_at.localeCompare(x.updated_at))) {
    const folder = foreignFolder(item);
    if (folder === null || item.room !== null) continue;
    const group = groups.get(folder);
    if (group === undefined) groups.set(folder, [item]);
    else if (!group.some((other) => other.id === item.id)) group.push(item);
  }
  const ordered = [...groups.entries()].map(([folder, list]) => ({ folder, items: list }));
  return ordered.sort((x, y) => Number(y.folder === first) - Number(x.folder === first) || y.items[0]!.updated_at.localeCompare(x.items[0]!.updated_at));
}
