// What this computer has: the engine, the account, the AI providers. Read once, refreshed on ask.
import { useCallback, useEffect, useRef, useState } from "react";
import { DaemonError, daemonMessage } from "@plural/client";
import { remember, remembered } from "~/lib/remembered";
import { daemon, reason, shell, type Account, type Catalog, type Engine } from "~/platform";
import { report, resolve } from "./problems";

export interface Setup {
  loading: boolean;
  engine: Engine | null;
  account: Account | null;
  catalog: Catalog | null;
  catalogError: string | null;
  /** The browser has held the question about this computer for a while: most likely it asks whether this page may reach the local network. */
  stuck: boolean;
  refresh: () => Promise<void>;
  refreshCatalog: () => Promise<void>;
}

const ONBOARDED = "plural.desktop.onboarded";
// The first run a person has seen: one made anew is shown once to everyone, those set up before too.
const VERSION = "2";
// A page in a browser does not hear when Plural is installed or signed in on the computer, so it asks again until it is ready.
const POLL_MS = 2500;
// A computer that is there answers at once; no answer after this long means the browser is holding the request.
const STUCK_MS = 3000;

/** Whether this computer still needs something from the person before it can run rooms. */
export function notReady(engine: Engine | null): boolean {
  return engine === null || !engine.installed || engine.problem !== null;
}

export function onboarded(): boolean {
  try {
    return localStorage.getItem(ONBOARDED) === VERSION;
  } catch {
    return false;
  }
}

export function markOnboarded(done: boolean): void {
  try {
    if (done) localStorage.setItem(ONBOARDED, VERSION);
    else localStorage.removeItem(ONBOARDED);
  } catch {
    // Only decides whether the tour shows again.
  }
}

export function useSetup(): Setup {
  const [loading, setLoading] = useState(true);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [account, setAccount] = useState<Account | null>(() => remembered("account"));
  const [catalog, setCatalog] = useState<Catalog | null>(() => remembered("catalog"));
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const refreshCatalog = useCallback(async () => {
    try {
      const found = await daemon().agentCatalog();
      setCatalog(found);
      // Without the end of a key, which the screens show and nothing should write down.
      remember("catalog", { ...found, presets: found.presets.map((preset) => ({ ...preset, key: { ...preset.key, last4: null } })) });
      setCatalogError(null);
    } catch (error) {
      setCatalogError(error instanceof DaemonError ? daemonMessage(error) : error instanceof Error ? error.message : String(error));
    }
  }, []);

  const [stuck, setStuck] = useState(false);
  const asking = useRef(false);

  const refresh = useCallback(async () => {
    // One question at a time: a held request is not asked again every few seconds.
    if (asking.current) return;
    asking.current = true;
    const slow = setTimeout(() => setStuck(true), STUCK_MS);
    try {
      const found = await shell().engine();
      setEngine(found.engine);
      // The account is its own answer: an engine that is missing or not signed in does not sign the person out.
      if (found.account !== null) {
        setAccount(found.account);
        remember("account", found.account);
        if (!found.account.linked) remember("organizations", null);
      }
      if (found.engine.installed) await refreshCatalog();
      resolve("setup");
    } catch (error) {
      // Asked on every return to the window: one lasting problem, not one per focus.
      report(reason(error), { key: "setup", sticky: true });
    } finally {
      clearTimeout(slow);
      asking.current = false;
      setStuck(false);
      setLoading(false);
    }
  }, [refreshCatalog]);

  // Only a browser has to wait for the person to finish a step in a terminal; the desktop app installs and links itself.
  const waiting = shell().kind === "browser" && shell().can.host && notReady(engine);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  useEffect(() => {
    void refresh();
    // Signing in or out from the terminal shows up when the window comes back.
    const again = () => void refresh();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [refresh]);

  return { loading, engine, account, catalog, catalogError, stuck, refresh, refreshCatalog };
}
