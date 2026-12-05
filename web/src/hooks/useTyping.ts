import { useEffect, useMemo } from "react";
import { TypingGate, type Command } from "@plural/client";

// The rules live in `client/` (TypingGate); this is the hook around them. The web copy goes away with `web/` (A4).
export function useTyping(enabled: boolean, send: (command: Command) => void) {
  const gate = useMemo(() => new TypingGate(send), [send]);
  useEffect(() => () => gate.dispose(), [gate]);
  return { activity: (text: string) => (enabled ? gate.activity(text) : undefined), stop: () => gate.stop() };
}
