// The tasks of a channel as this page knows them (ADR 0057). A list is asked for when it is shown and again when
// the organization's stream says that a task changed, as many of it as were on screen.
import { useCallback, useEffect, useRef, useState } from "react";
import type { TaskQuery, TeamTask, TeamTaskCounts, TeamTaskPage } from "@plural/client";
import { hub } from "./hub";

export interface TaskList {
  /** Null until the hub has answered. */
  items: TeamTask[] | null;
  counts: TeamTaskCounts | null;
  /** Asks for the next page; null when all of it is here. */
  more: (() => void) | null;
  loading: boolean;
  error: Error | null;
  /** This hub has no tasks: nothing of them is shown. */
  missing: boolean;
  refresh: () => void;
}

const PAGE = 50;
// Several changes at once, as when one closed task frees others, are one ask.
const SETTLE_MS = 150;

/** Pages of a list, until there are `wanted` of them or no more. */
export async function pagesOf(ask: (cursor: string | undefined) => Promise<TeamTaskPage>, wanted: number): Promise<{ items: TeamTask[]; counts: TeamTaskCounts; next: string | null }> {
  const items: TeamTask[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await ask(cursor);
    items.push(...page.items);
    const next = page.next_cursor ?? null;
    if (next === null || items.length >= wanted) return { items, counts: page.counts, next };
    cursor = next;
  }
}

/** A list of `channel`; with `channel` null nothing is asked. `at` changes when a task did. */
export function useTaskList(channel: string | null, query: Omit<TaskQuery, "cursor" | "limit">, at: number, wanted = PAGE): TaskList {
  const key = channel === null ? null : JSON.stringify([channel, query]);
  const [state, setState] = useState<{ key: string | null; items: TeamTask[] | null; counts: TeamTaskCounts | null; next: string | null; loading: boolean; error: Error | null; missing: boolean }>({ key: null, items: null, counts: null, next: null, loading: false, error: null, missing: false });
  const [asked, setAsked] = useState(0);
  const count = useRef(wanted);
  const shownKey = useRef<string | null>(null);
  // The last ask wins: an answer to an earlier one is dropped.
  const turn = useRef(0);
  const load = useCallback(async () => {
    if (channel === null || key === null) return;
    const mine = ++turn.current;
    setState((was) => ({ ...(was.key === key ? was : { ...was, items: null, counts: null, next: null, missing: false }), key, loading: true }));
    try {
      const found = await pagesOf((cursor) => hub().tasks(channel, { ...query, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) }), count.current);
      if (turn.current === mine) setState({ key, ...found, loading: false, error: null, missing: false });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (turn.current === mine) setState((was) => ({ ...was, loading: false, error: error instanceof Error ? error : new Error(String(error)), missing: status === 404 || status === 405 }));
    }
    // `key` says when the query asks for something else.
  }, [key]);
  useEffect(() => {
    if (key === null) return;
    const fresh = shownKey.current !== key;
    if (fresh) count.current = wanted;
    shownKey.current = key;
    const timer = setTimeout(() => void load(), fresh ? 0 : SETTLE_MS);
    return () => clearTimeout(timer);
  }, [key, at, asked, load]);
  useEffect(() => () => void (turn.current += 1), []);
  const refresh = useCallback(() => setAsked((now) => now + 1), []);
  const current = state.key === key ? state : { items: null, counts: null, next: null, loading: key !== null, error: null, missing: false };
  const more = current.next === null || current.loading ? null : () => {
    count.current = (current.items?.length ?? 0) + PAGE;
    void load();
  };
  return { items: current.items, counts: current.counts, more, loading: current.loading, error: current.error, missing: current.missing, refresh };
}
