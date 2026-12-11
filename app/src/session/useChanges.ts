// The git side of a hosted session, owned in one place: which repository is looked at, what changed in it, and the
// action under way. The Changes tab and the wide diff show the same state, so neither can fall behind the other.
import type { FeedItem } from "@plural/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { reason, shell, type ChangedFile, type GitStatus, type Repository } from "~/platform";

/** What asks to be confirmed before it is thrown away. */
export type Discard = { file: ChangedFile; hunk: string | null };

/** What the tab lists: the changes on disk, the commits (of the branch, or of one file) or the stashes. */
export type ChangesView = { tab: "changes" | "history" | "stashes"; path: string | null };

const CHANGES: ChangesView = { tab: "changes", path: null };

export interface Changes {
  room: string;
  /** Null until they are read. */
  repositories: Repository[] | null;
  active: Repository | null;
  pick: (path: string) => void;
  /** The active repository's; a new object each time git was read again. Null until it is read. */
  status: GitStatus | null;
  /** Why git could not be read. */
  error: string | null;
  /** Why the last action failed. Apart from `error`, which the refresh after every action clears. */
  failure: string | null;
  dismiss: () => void;
  loading: boolean;
  /** What the action under way was started as: a file's path, or a name of its own. */
  busy: string | null;
  act: (key: string, work: () => Promise<unknown>) => Promise<void>;
  refresh: () => Promise<void>;
  discard: Discard | null;
  setDiscard: (discard: Discard | null) => void;
  view: ChangesView;
  setView: (view: ChangesView) => void;
}

/** The finished tool runs in the feed; a new one means the agent may have changed files. */
function finishedTools(items: FeedItem[]): number {
  let count = 0;
  for (const item of items) if (item.kind === "tool" && item.status !== "running") count++;
  return count;
}

// The repository a room was left at, kept while the window is open.
const chosen = new Map<string, string>();

/** The repository to show: the one already shown while it is there, else the first with changes. */
export function pickRepository(repositories: Repository[], shown: string | null): Repository | null {
  return repositories.find((item) => item.path === shown) ?? repositories.find((item) => item.changed > 0) ?? repositories[0] ?? null;
}

/** `open` is whether anything on screen shows it; git is left alone while nothing does. */
export function useChanges(room: string | null, items: FeedItem[], open: boolean): Changes | null {
  const [repositories, setRepositories] = useState<Repository[] | null>(null);
  const [repo, setRepo] = useState<string | null>(() => (room === null ? null : (chosen.get(room) ?? null)));
  const [held, setHeld] = useState<{ repo: string; status: GitStatus } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [discard, setDiscard] = useState<Discard | null>(null);
  const [view, setView] = useState(CHANGES);
  const active = repositories === null ? null : pickRepository(repositories, repo);
  const at = useRef<string | null>(null);
  at.current = active?.path ?? null;

  const show = useCallback(
    (path: string) => {
      if (room !== null) chosen.set(room, path);
      setRepo(path);
    },
    [room],
  );
  const pick = useCallback(
    (path: string) => {
      setFailure(null);
      setError(null);
      // A file's history is of the repository it is in.
      setView((current) => (current.path === null ? current : CHANGES));
      show(path);
    },
    [show],
  );

  // Refreshes overlap (focus, a finished tool, an action); only the latest one of each kind may land.
  const listing = useRef(0);
  const reading = useRef(0);
  const list = useCallback(async () => {
    if (room === null) return;
    const mine = ++listing.current;
    try {
      const next = await shell().gitRepositories(room);
      if (mine !== listing.current) return;
      setRepositories(next);
      setError(null);
      // Held from here on, so a repository that gets its first change does not take the tab over.
      const picked = pickRepository(next, chosen.get(room) ?? null);
      if (picked !== null) show(picked.path);
    } catch (caught) {
      if (mine === listing.current) setError(reason(caught));
    }
  }, [room, show]);
  const read = useCallback(
    async (path: string) => {
      if (room === null) return;
      const mine = ++reading.current;
      setLoading(true);
      try {
        const status = await shell().gitStatus(room, path);
        if (mine !== reading.current) return;
        setHeld({ repo: path, status });
        setError(null);
      } catch (caught) {
        if (mine === reading.current) setError(reason(caught));
      } finally {
        if (mine === reading.current) setLoading(false);
      }
    },
    [room],
  );
  const refresh = useCallback(async () => {
    await Promise.all([list(), at.current === null ? undefined : read(at.current)]);
  }, [list, read]);

  // Read when it comes on screen, when the window comes back into focus, and after each tool run the agent finishes.
  const finished = open ? finishedTools(items) : 0;
  const seen = useRef(-1);
  useEffect(() => {
    if (!open) {
      seen.current = -1;
      return;
    }
    const timer = window.setTimeout(() => void refresh(), seen.current === -1 ? 0 : 400);
    seen.current = finished;
    return () => window.clearTimeout(timer);
  }, [open, refresh, finished]);
  useEffect(() => {
    if (!open) return;
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [open, refresh]);
  // Another repository: its state is read at once, without listing them all again.
  const path = active?.path ?? null;
  useEffect(() => {
    if (open && path !== null) void read(path);
  }, [open, path, read]);

  const act = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    setFailure(null);
    try {
      await work();
    } catch (caught) {
      setFailure(reason(caught));
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  if (room === null) return null;
  return {
    room,
    repositories,
    active,
    pick,
    status: held !== null && held.repo === path ? held.status : null,
    error,
    failure,
    dismiss: () => {
      setFailure(null);
      setError(null);
    },
    loading,
    busy,
    act,
    refresh,
    discard,
    setDiscard,
    view,
    setView,
  };
}
