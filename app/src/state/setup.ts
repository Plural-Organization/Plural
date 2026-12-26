// What this computer has: the engine, the account, the AI providers. Read once, refreshed on ask.
import { useCallback, useEffect, useMemo, useState } from "react";
import { DaemonError, daemonMessage } from "@plural/client";
import { remember, remembered } from "~/lib/remembered";
import { daemon, reason, shell, type Account, type Catalog, type Engine, type Shell } from "~/platform";
import { report, resolve } from "./problems";

export interface Setup {
  loading: boolean;
  engine: Engine | null;
  /** Null until it is known: nobody has said the person is signed out. */
  account: Account | null;
  catalog: Catalog | null;
  catalogError: string | null;
  /** The browser has held the question about this computer for a while: most likely it asks whether this page may reach the local network. */
  stuck: boolean;
  /** An answer is on its way, or is asked for again by itself: what is not known yet may still come. */
  connecting: boolean;
  refresh: () => Promise<void>;
  refreshCatalog: () => Promise<void>;
}

// A page in a browser does not hear when Plural is installed or signed in on the computer, so it asks again until it is ready.
const POLL_MS = 2500;
// While the accounts service is away nothing waits for the person, and every page there is asks.
const AWAY_POLL_MS = 10_000;
// A computer that is there answers at once; no answer after this long means the browser is holding the request.
const STUCK_MS = 3000;

/** Whether this computer still needs something from the person before it can run rooms. */
export function notReady(engine: Engine | null): boolean {
  return engine === null || !engine.installed || engine.problem !== null;
}

/** Whether the window about the engine opens. A page waits for a computer the browser may be holding back; the
 * desktop app starts the engine itself, which takes longer than that after an update, and asks only for a missing one. */
export function needsEngine(browser: boolean, { engine, stuck }: Pick<Setup, "engine" | "stuck">): boolean {
  return engine === null ? browser && stuck : !engine.installed || (browser && engine.problem !== null);
}

/** Whether a call that failed is explained by a screen of its own: an engine that is missing, or in a browser not signed in to. */
export function hasOwnScreen(error: unknown, engine: Engine | null, browser: boolean): boolean {
  if (!(error instanceof DaemonError && ["unreachable", "accounts_unreachable", "signin", "not_linked", "bad_ticket"].includes(error.code))) return false;
  return browser ? notReady(engine) : engine?.installed !== true;
}

/** How often what this computer has is asked again by itself. Only a browser has to wait for the person to finish a step in a
 * terminal, or for the accounts service to come back; the desktop app installs and links itself. */
export function pollEvery({ kind, can }: Pick<Shell, "kind" | "can">, { loading, engine, account }: Pick<Setup, "loading" | "engine" | "account">): number | null {
  if (kind !== "browser") return null;
  // With nothing to say about the engine it was not looked for: nobody here waits for one.
  if (can.host && notReady(engine) && (engine === null || engine.installed || engine.problem !== null)) return POLL_MS;
  return !loading && account === null ? AWAY_POLL_MS : null;
}

/** What stands where the account or the AI would, while it is not known: nobody waits on a question that is not being asked. */
export function unknownYet(connecting: boolean): string {
  return connecting ? "Connecting…" : "Not known yet";
}

/** One question at a time: a held request is not asked again every few seconds. Asked meanwhile, as by somebody who
 * just signed in, it is asked once more after, as the answer on its way may be from before that. */
export function oneAtATime(ask: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  return () => {
    again = running !== null;
    return (running ??= (async () => {
      do {
        again = false;
        await ask();
      } while (again);
    })().finally(() => (running = null)));
  };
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
      setCatalogError(reason(error));
    }
  }, []);

  const [stuck, setStuck] = useState(false);

  const ask = useCallback(async () => {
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
      setStuck(false);
      setLoading(false);
    }
  }, [refreshCatalog]);
  const refresh = useMemo(() => oneAtATime(ask), [ask]);

  const every = pollEvery(shell(), { loading, engine, account });
  useEffect(() => {
    if (every === null) return;
    const timer = setInterval(() => void refresh(), every);
    return () => clearInterval(timer);
  }, [every, refresh]);

  useEffect(() => {
    void refresh();
    // Signing in or out from the terminal shows up when the window comes back.
    const again = () => void refresh();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [refresh]);

  return { loading, engine, account, catalog, catalogError, stuck, connecting: loading || every !== null, refresh, refreshCatalog };
}
