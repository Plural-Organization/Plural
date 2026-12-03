// What this computer has: the engine, the account, the AI providers. Read once, refreshed on ask.
import { useCallback, useEffect, useState } from "react";
import { DaemonError, daemonMessage } from "@plural/client";
import { daemon, desktop, type Account, type Catalog, type Engine } from "~/platform";

export interface Setup {
  loading: boolean;
  engine: Engine | null;
  account: Account | null;
  catalog: Catalog | null;
  catalogError: string | null;
  refresh: () => Promise<void>;
  refreshCatalog: () => Promise<void>;
}

const ONBOARDED = "plural.desktop.onboarded";

export function onboarded(): boolean {
  try {
    return localStorage.getItem(ONBOARDED) === "1";
  } catch {
    return false;
  }
}

export function markOnboarded(done: boolean): void {
  try {
    if (done) localStorage.setItem(ONBOARDED, "1");
    else localStorage.removeItem(ONBOARDED);
  } catch {
    // Only decides whether the tour shows again.
  }
}

export function useSetup(): Setup {
  const [loading, setLoading] = useState(true);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const refreshCatalog = useCallback(async () => {
    try {
      setCatalog(await daemon().agentCatalog());
      setCatalogError(null);
    } catch (error) {
      setCatalogError(error instanceof DaemonError ? daemonMessage(error) : error instanceof Error ? error.message : String(error));
    }
  }, []);

  const refresh = useCallback(async () => {
    const found = await desktop().engine();
    setEngine(found.engine);
    // A check that failed says nothing about the account: keep what was known.
    if (found.engine.problem === null) setAccount(found.account);
    if (found.engine.installed) await refreshCatalog();
    setLoading(false);
  }, [refreshCatalog]);

  useEffect(() => {
    void refresh();
    // Signing in or out from the terminal shows up when the window comes back.
    const again = () => void refresh();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [refresh]);

  return { loading, engine, account, catalog, catalogError, refresh, refreshCatalog };
}
