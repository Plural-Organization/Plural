// What an organization and its channels know (ADR 0027), as the hub tells it. Asked when the page
// opens and again whenever the organization's event stream says the context changed.
import { useCallback, useEffect, useState } from "react";
import type { ChatMessage, ContextEntry, ContextHit, ContextRevision, ContextStatus } from "@plural/client";
import { wordsOf } from "~/lib/stickers";
import { hub } from "./hub";

export type ContextScope = { organization: string } | { channel: string };

/** Pinned entries of one scope go to agents in whole, at most this many characters together. */
export const PINNED_MAX = 8_000;

export const scopeKey = (scope: ContextScope): string => ("organization" in scope ? `o:${scope.organization}` : `c:${scope.channel}`);

export interface Entries {
  items: ContextEntry[] | null;
  error: Error | null;
  refresh: () => void;
}

/** The entries of `scope` with `status`, asked again when `version` moves. */
export function useContextEntries(scope: ContextScope, status: ContextStatus, version: number): Entries {
  const key = `${scopeKey(scope)}:${status}`;
  const [state, setState] = useState<{ key: string; items: ContextEntry[] | null; error: Error | null }>({ key, items: null, error: null });
  const [asked, setAsked] = useState(0);
  const refresh = useCallback(() => setAsked((count) => count + 1), []);
  useEffect(() => {
    let alive = true;
    hub()
      .context(scope, status)
      .then(
        (items) => alive && setState({ key, items, error: null }),
        (error: unknown) => alive && setState((before) => ({ key, items: before.key === key ? before.items : null, error: error instanceof Error ? error : new Error(String(error)) })),
      );
    return () => {
      alive = false;
    };
    // `scope` is a new object on every render; `key` names it.
  }, [key, version, asked]);
  const current = state.key === key;
  return { items: current ? state.items : null, error: current ? state.error : null, refresh };
}

/** The active entries matching `query`, after the person stops typing for a moment. */
export function useContextSearch(organization: string, channel: string | null, query: string, version: number): { hits: ContextHit[] | null; error: Error | null } {
  const [state, setState] = useState<{ key: string; hits: ContextHit[] | null; error: Error | null }>({ key: "", hits: null, error: null });
  const words = query.trim();
  const key = `${organization}:${channel ?? ""}:${words}`;
  useEffect(() => {
    if (words === "") return;
    let alive = true;
    const timer = setTimeout(() => {
      hub()
        .searchContext(organization, words, channel)
        .then(
          (page) => alive && setState({ key, hits: page.items, error: null }),
          (error: unknown) => alive && setState({ key, hits: null, error: error instanceof Error ? error : new Error(String(error)) }),
        );
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key, version]);
  return words === "" || state.key !== key ? { hits: null, error: null } : { hits: state.hits, error: state.error };
}

export function useContextHistory(entry: string | null, version: number): ContextRevision[] | null {
  const [state, setState] = useState<{ entry: string | null; items: ContextRevision[] | null }>({ entry: null, items: null });
  useEffect(() => {
    if (entry === null) return;
    let alive = true;
    hub()
      .contextHistory(entry)
      .then((items) => alive && setState({ entry, items }), () => alive && setState({ entry, items: [] }));
    return () => {
      alive = false;
    };
  }, [entry, version]);
  return state.entry === entry ? state.items : null;
}

/** How many characters the pinned active pages of a list take, besides `except`. */
export function pinnedSize(items: readonly ContextEntry[], except: string | null = null): number {
  return items.reduce((sum, entry) => sum + (entry.pinned && entry.status === "active" && entry.id !== except ? entry.title.length + entry.body.length : 0), 0);
}

export interface PageNode {
  entry: ContextEntry;
  children: PageNode[];
}

/** The pages as a tree, each level in order. A page whose parent is not in the list stands at the top. */
export function pageTree(items: readonly ContextEntry[]): PageNode[] {
  const nodes = new Map(items.map((entry) => [entry.id, { entry, children: [] as PageNode[] }]));
  const top: PageNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.entry.parent_id ? nodes.get(node.entry.parent_id) : undefined;
    (parent ? parent.children : top).push(node);
  }
  const order = (level: PageNode[]) => {
    level.sort((a, b) => a.entry.position - b.entry.position);
    level.forEach((node) => order(node.children));
  };
  order(top);
  return top;
}

/** The pages above `id`, from the top. */
export function trail(items: readonly ContextEntry[], id: string): ContextEntry[] {
  const byId = new Map(items.map((entry) => [entry.id, entry]));
  const path: ContextEntry[] = [];
  let at = byId.get(id)?.parent_id ?? null;
  while (at && !path.some((entry) => entry.id === at)) {
    const entry = byId.get(at);
    if (!entry) break;
    path.unshift(entry);
    at = entry.parent_id ?? null;
  }
  return path;
}

/** Where a page goes between two neighbours, or after the last. */
export function between(before: number | null, after: number | null): number {
  if (before === null && after === null) return 1;
  if (before === null) return after! - 1;
  if (after === null) return before + 1;
  return (before + after) / 2;
}

const once = (): string => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const idempotency = once;

/** A message as a page: its first line names it, and its pictures and files come along. */
export function pageFrom(message: ChatMessage): { title: string; body: string } {
  const text = wordsOf(message.body);
  const first = text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
  const title = first.replace(/^#+\s*/, "").replace(/[*_`~]/g, "").slice(0, 80);
  const files = message.attachments.map((item) => (item.kind === "image" ? `![${item.name}](plural-attachment:${item.id})` : `[📎 ${item.name}](plural-attachment:${item.id})`));
  return { title, body: [text.trim(), ...files].filter((part) => part !== "").join("\n\n") };
}
