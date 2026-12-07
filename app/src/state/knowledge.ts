// What an organization and its channels know (ADR 0027), as the hub tells it. Asked when the page
// opens and again whenever the organization's event stream says the context changed.
import { useCallback, useEffect, useState } from "react";
import type { ContextEntry, ContextHit, ContextRevision, ContextStatus } from "@plural/client";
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

/** How many characters the pinned active entries of a list take, besides `except`. */
export function pinnedSize(items: readonly ContextEntry[], except: string | null = null): number {
  return items.reduce((sum, entry) => sum + (entry.pinned && entry.status === "active" && entry.id !== except ? entry.body.length : 0), 0);
}

const once = (): string => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const idempotency = once;
