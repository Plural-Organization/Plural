// What the person lets happen to a colleague's question without them (ADR 0026): per sender, kept on this
// computer, and only for an `ask`. A task or a review never has a rule: it starts when the person says so.
import { useSyncExternalStore } from "react";
import type { HubInboxItem } from "@plural/client";
import { onOtherTab } from "~/lib/otherTabs";

/** `queue`: after the current run of a session of theirs. `draft`: their agent reads and writes a reply for them to send. */
export type RuleDo = "queue" | "draft";

export interface InboxRule {
  /** The sender's account. */
  account: string;
  does: RuleDo;
  /** When the rule was made: nothing sent before it is touched. */
  since: string;
}

/** A session of this computer a rule may use. */
export interface RuleRoom {
  room: string;
  idle: boolean;
  lastActivity: number;
}

const KEY = "plural.desktop.inbox.rules";
const HANDLED = "plural.desktop.inbox.handled";
const KEPT = 500;

function read<T>(key: string, empty: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? empty;
  } catch {
    return empty;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Still applies until the window closes.
  }
}

let rules = read<InboxRule[]>(KEY, []);
const listeners = new Set<() => void>();
onOtherTab([KEY], () => {
  rules = read<InboxRule[]>(KEY, []);
  listeners.forEach((listener) => listener());
});

export const inboxRules = (): InboxRule[] => rules;

/** One rule per sender: a new choice replaces the old one. */
export function setRule(account: string, does: RuleDo | null, now = new Date()): void {
  rules = rules.filter((rule) => rule.account !== account);
  if (does !== null) rules = [...rules, { account, does, since: now.toISOString() }];
  write(KEY, rules);
  listeners.forEach((listener) => listener());
}

export function useInboxRules(): InboxRule[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => rules,
  );
}

const handled = new Set<string>(read<string[]>(HANDLED, []));
onOtherTab([HANDLED], () => read<string[]>(HANDLED, []).forEach((id) => handled.add(id)));

/** An item a rule already dealt with, on this computer: asked once, even after a restart. */
export function markHandled(id: string): void {
  handled.add(id);
  write(HANDLED, [...handled].slice(-KEPT));
}

export const wasHandled = (id: string): boolean => handled.has(id);

/** The rule that applies to an item, or null: only a question, still new, sent after the rule was made. */
export function ruleFor(item: HubInboxItem, all: readonly InboxRule[]): InboxRule | null {
  if (item.kind !== "ask" || item.state !== "new") return null;
  const rule = all.find((found) => found.account === item.from_account);
  // Compared as times: the hub may write its own offset or fractions.
  return rule !== undefined && Date.parse(item.created_at) > Date.parse(rule.since) ? rule : null;
}

/**
 * The session a rule uses: the one the sender named if this computer has it, else the one worked in last.
 * A draft needs one that is not running; a queue goes to any. None: the item stays as it is.
 */
export function roomFor(item: HubInboxItem, does: RuleDo, rooms: readonly RuleRoom[]): string | null {
  const usable = rooms.filter((room) => does === "queue" || room.idle);
  const named = usable.find((room) => room.room === item.to_room);
  return named?.room ?? [...usable].sort((a, b) => b.lastActivity - a.lastActivity)[0]?.room ?? null;
}

/** What to do now: each fresh item a rule covers, once, with its room. */
export function due(items: readonly HubInboxItem[], all: readonly InboxRule[], rooms: readonly RuleRoom[], busy: ReadonlySet<string>): { item: HubInboxItem; does: RuleDo; room: string }[] {
  const found: { item: HubInboxItem; does: RuleDo; room: string }[] = [];
  for (const item of items) {
    if (busy.has(item.id) || wasHandled(item.id)) continue;
    const rule = ruleFor(item, all);
    const room = rule === null ? null : roomFor(item, rule.does, rooms);
    if (rule !== null && room !== null) found.push({ item, does: rule.does, room });
  }
  return found;
}
