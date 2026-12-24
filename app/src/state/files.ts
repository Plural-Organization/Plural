// The files of a channel as this page knows them (ADR 0062). They are asked for when they are shown, and again when the
// organization's stream says that something with files changed.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChannelFile, ChannelFileDetail, FileQuery } from "@plural/client";
import { hub } from "./hub";

const PAGE = 50;
// Several changes at once are one ask.
const SETTLE_MS = 200;

export interface FileList {
  /** Null until the hub has answered. */
  items: ChannelFile[] | null;
  more: (() => void) | null;
  error: Error | null;
  /** This hub has no files. */
  missing: boolean;
  refresh: () => void;
}

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

/** The files of `channel`; with `channel` null nothing is asked. `at` changes when a file may have. */
export function useFileList(channel: string | null, query: Omit<FileQuery, "cursor" | "limit">, at: number, wanted = PAGE): FileList {
  const key = channel === null ? null : JSON.stringify([channel, query]);
  const [state, setState] = useState<{ key: string | null; items: ChannelFile[] | null; next: string | null; error: Error | null; missing: boolean }>({ key: null, items: null, next: null, error: null, missing: false });
  const [asked, setAsked] = useState(0);
  const count = useRef(wanted);
  const shownKey = useRef<string | null>(null);
  // The last ask wins: an answer to an earlier one is dropped.
  const turn = useRef(0);
  useEffect(() => {
    if (channel === null || key === null) return;
    const fresh = shownKey.current !== key;
    if (fresh) count.current = wanted;
    shownKey.current = key;
    const mine = ++turn.current;
    const load = async () => {
      try {
        const items: ChannelFile[] = [];
        let next: string | null = null;
        do {
          const page = await hub().files(channel, { ...query, limit: Math.min(PAGE, wanted), ...(next === null ? {} : { cursor: next }) });
          if (turn.current !== mine) return;
          if (page === null) return setState({ key, items: null, next: null, error: null, missing: true });
          items.push(...page.items);
          next = page.next_cursor ?? null;
        } while (next !== null && items.length < count.current);
        setState({ key, items, next, error: null, missing: false });
      } catch (error) {
        if (turn.current === mine) setState((was) => ({ ...(was.key === key ? was : { key, items: null, next: null, missing: false }), error: asError(error) }));
      }
    };
    const timer = setTimeout(() => void load(), fresh ? 0 : SETTLE_MS);
    return () => clearTimeout(timer);
    // `key` says when the query asks for something else.
  }, [key, at, asked]);
  useEffect(() => () => void (turn.current += 1), []);
  const refresh = useCallback(() => setAsked((now) => now + 1), []);
  const current = state.key === key ? state : { items: null, next: null, error: null, missing: false };
  const more = current.next === null ? null : () => {
    count.current = (current.items?.length ?? 0) + PAGE;
    refresh();
  };
  return { items: current.items, more, error: current.error, missing: current.missing, refresh };
}

/** One file with its versions and notes; `set` shows an answer at once, before the stream tells of it. */
export function useFile(id: string, at: number): { detail: ChannelFileDetail | null; error: Error | null; set: (detail: ChannelFileDetail) => void } {
  const [state, setState] = useState<{ detail: ChannelFileDetail | null; error: Error | null }>({ detail: null, error: null });
  const turn = useRef(0);
  useEffect(() => {
    const mine = ++turn.current;
    hub().file(id).then(
      (detail) => turn.current === mine && setState({ detail, error: null }),
      (error: unknown) => turn.current === mine && setState((was) => ({ ...was, error: asError(error) })),
    );
    return () => void (turn.current += 1);
  }, [id, at]);
  const set = useCallback((detail: ChannelFileDetail) => {
    turn.current += 1;
    setState({ detail, error: null });
  }, []);
  return { ...state, set };
}
