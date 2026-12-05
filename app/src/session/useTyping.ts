// The room hears when this person types. The rules live in `client/` (TypingGate); this is the hook around them.
import { useEffect, useMemo } from "react";
import { TypingGate, type Command } from "@plural/client";

export function useTyping(enabled: boolean, send: (command: Command) => void) {
  const gate = useMemo(() => new TypingGate(send), [send]);
  useEffect(() => () => gate.dispose(), [gate]);
  return { activity: (text: string) => (enabled ? gate.activity(text) : undefined), stop: () => gate.stop() };
}
