// Sharing through the person's own tunnel: which program they chose (a preference), which are
// installed, and the live state of each session's tunnel as the main process reports it.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { desktop, type TunnelKind, type TunnelStatus, type TunnelTool } from "~/platform";
import { trackSetting } from "~/lib/analytics";

const KEY = "plural.desktop.tunnel";

export function tunnelKind(): TunnelKind {
  try {
    return localStorage.getItem(KEY) === "ngrok" ? "ngrok" : "cloudflared";
  } catch {
    return "cloudflared";
  }
}

export function useTunnelKind(): [TunnelKind, (kind: TunnelKind) => void] {
  const [kind, setKind] = useState<TunnelKind>(tunnelKind);
  return [
    kind,
    (next) => {
      if (next !== kind) trackSetting("tunnel");
      try {
        localStorage.setItem(KEY, next);
      } catch {
        // Applies while the window is open.
      }
      setKind(next);
    },
  ];
}

/** The tunnel programs on this computer; `refresh` looks again after the person installs one. */
export function useTunnelTools(): { tools: TunnelTool[] | null; refresh: () => void } {
  const [tools, setTools] = useState<TunnelTool[] | null>(null);
  const refresh = useCallback(() => {
    void desktop()
      .tunnelTools()
      .then(setTools, () => setTools([]));
  }, []);
  useEffect(refresh, [refresh]);
  return { tools, refresh };
}

// Every status the main process sent, by room (or by folder while a new session is starting).
let statuses: Record<string, TunnelStatus> = {};
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | null = null;

function subscribe(listener: () => void): () => void {
  if (unsubscribe === null) {
    unsubscribe = desktop().onTunnel((status) => {
      statuses = { ...statuses, [status.room ?? `folder:${status.folder}`]: status };
      if (status.room !== null) {
        const { [`folder:${status.folder}`]: _done, ...rest } = statuses;
        statuses = rest;
      }
      listeners.forEach((each) => each());
    });
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The newest state of a room's tunnel: what the main process last said, else what `hosted` says. */
export function useTunnelStatus(room: string | null, fallback: TunnelStatus | null = null): TunnelStatus | null {
  const all = useSyncExternalStore(subscribe, () => statuses);
  return (room === null ? null : all[room]) ?? fallback;
}

/** The tunnel a new session in `folder` is opening, before it has a room. */
export function useStartingTunnel(folder: string | null): TunnelStatus | null {
  const all = useSyncExternalStore(subscribe, () => statuses);
  return folder === null ? null : (all[`folder:${folder}`] ?? null);
}

/** "wss://abc.trycloudflare.com" reads as "abc.trycloudflare.com". */
export function tunnelHost(url: string | null): string {
  if (url === null) return "";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
