// Apart from joined.ts: the session store reads that one, and must not pull in the page's language.
import { t } from "~/i18n";
import type { Joined } from "./joined";

/** What to call a joined room: the hub's name for it, or whose it is. */
export function joinedTitle(entry: Pick<Joined, "title" | "host">): string {
  return entry.title ?? (entry.host ? t("{name}'s session", { name: entry.host }) : t("Joined session"));
}
