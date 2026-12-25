// The person's inbox across organizations (ADR 0026): what is still waiting, and putting an item to work.
import type { Command, HubInboxItem, TeamTask } from "@plural/client";
type InboxStart = Extract<Command, { type: "inbox.start" }>;

const OPEN: ReadonlySet<string> = new Set(["new", "seen", "accepted"]);

const due = (item: HubInboxItem, now: number) => item.state === "snoozed" && Date.parse(item.snoozed_until ?? "") <= now;

/** What is still in front of the person: not resolved, and not put off until later. Newest first. */
export function waitingItems(items: readonly HubInboxItem[], now: number): HubInboxItem[] {
  return items.filter((item) => OPEN.has(item.state) || due(item, now)).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

const FOLLOWED: ReadonlySet<string> = new Set(["new", "seen", "accepted", "snoozed"]);

/** What the person sent and nobody has resolved yet: what they wait on. Newest first. */
export function waitingOn(sent: readonly HubInboxItem[]): HubInboxItem[] {
  return sent.filter((item) => FOLLOWED.has(item.state)).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** A colleague's answer to something this person sent: it can be taken on into a session, by a button only. */
export const isAnswer = (item: HubInboxItem): boolean => item.kind === "message" && item.reply_to !== null;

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

/** The tasks others offered since the last look. `before` null is the first one, which announces nothing. */
export function newOffers(before: ReadonlySet<string> | null, offers: readonly TeamTask[]): TeamTask[] {
  return before === null ? [] : offers.filter((task) => !before.has(task.id) && (task.handoff?.waits === true || task.offered_by !== task.offered_to));
}

/** The work this person was asked to look at since the last look, told like a new offer. */
export function newReviews(before: ReadonlySet<string> | null, reviews: readonly TeamTask[]): TeamTask[] {
  return before === null ? [] : reviews.filter((task) => !before.has(task.id));
}

/** The command that puts an item to work in a room, as work or as a read-only draft of a reply. */
export function startCommand(item: HubInboxItem, from: string, delivery: "follow_up" | "steer", mode: "work" | "draft" = "work"): InboxStart {
  return {
    type: "inbox.start",
    item_id: item.id,
    from_account: item.from_account,
    from_name: from.slice(0, 80),
    text: item.text,
    delivery,
    attachments: item.attachments ?? [],
    mode,
    // The host picks the draft's instruction by kind: a handoff draft writes a handoff note, not a reply.
    kind: item.kind,
    ...(mode === "draft" ? { client_request_id: `draft-${item.id}-${Date.now().toString(36)}` } : {}),
  };
}

/**
 * Accepts on the hub first, which refuses a withdrawn item, then hands the prompt to the room. An item
 * already accepted is only handed over again, so a start the room refused can be tried once more.
 */
export async function startItem(item: HubInboxItem, from: string, delivery: "follow_up" | "steer", accept: () => Promise<unknown>, send: (command: Command) => Promise<void>): Promise<void> {
  if (item.state !== "accepted") await accept();
  await send(startCommand(item, from, delivery));
}
