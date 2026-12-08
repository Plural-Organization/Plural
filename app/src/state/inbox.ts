// The person's inbox across organizations (ADR 0026): what is still waiting, and putting an item to work.
import type { Command, HubInboxItem } from "@plural/client";

const OPEN: ReadonlySet<string> = new Set(["new", "seen", "accepted"]);

const due = (item: HubInboxItem, now: number) => item.state === "snoozed" && Date.parse(item.snoozed_until ?? "") <= now;

/** What is still in front of the person: not resolved, and not put off until later. Newest first. */
export function waitingItems(items: readonly HubInboxItem[], now: number): HubInboxItem[] {
  return items.filter((item) => OPEN.has(item.state) || due(item, now)).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

const unseen = (items: readonly HubInboxItem[], now: number) => items.filter((item) => item.state === "new" || due(item, now));

export const unseenCount = (items: readonly HubInboxItem[], now: number): number => unseen(items, now).length;

/**
 * What became unseen since the last look: an item that came, or one put off whose time came. `before`
 * null is the first look, which announces nothing: the count already shows what was waiting.
 */
export function arrivals(before: ReadonlySet<string> | null, items: readonly HubInboxItem[], now: number): { fresh: HubInboxItem[]; ids: Set<string> } {
  const found = unseen(items, now);
  return { fresh: before === null ? [] : found.filter((item) => !before.has(item.id)), ids: new Set(found.map((item) => item.id)) };
}

/**
 * Accepts on the hub first, which refuses a withdrawn item, then hands the prompt to the room. An item
 * already accepted is only handed over again, so a start the room refused can be tried once more.
 */
export async function startItem(item: HubInboxItem, from: string, delivery: "follow_up" | "steer", accept: () => Promise<unknown>, send: (command: Command) => Promise<void>): Promise<void> {
  if (item.state !== "accepted") await accept();
  // shortcut: attachments stay on the card, no sender makes any for a startable item yet; add them to the prompt when one does.
  await send({ type: "inbox.start", item_id: item.id, from_account: item.from_account, from_name: from.slice(0, 80), text: item.text, delivery });
}
