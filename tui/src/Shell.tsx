import { useRenderer } from "@opentui/react";
import { useEffect, useState } from "react";
import { App, type AppProps, type Phase } from "./App";
import { DEFAULT_SETTINGS, type Settings } from "@plural/engine/settings";

export interface ShellProps {
  app: AppProps;
}

const TITLES: Record<Phase, string> = {
  waiting: "plural · ⚠ waiting for you",
  running: "plural · ● working",
  done: "plural · ✓ done",
  idle: "plural",
};

export function Shell({ app }: ShellProps) {
  const renderer = useRenderer();
  const [settings, setSettings] = useState<Settings>(app.settings ?? DEFAULT_SETTINGS);
  const [phase, setPhase] = useState<Phase>("idle");

  useEffect(() => {
    try {
      renderer.setTerminalTitle(TITLES[phase]);
    } catch {
      return;
    }
  }, [phase]);

  const change = (next: Settings): void => {
    setSettings(next);
    app.onSettings?.(next);
  };

  return <App {...app} settings={settings} onSettings={change} onSummary={(next) => setPhase(next.phase)} />;
}
