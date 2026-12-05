// New sessions this person hosts start the way Settings says: every message to the agent, or only
// ones tagging it. Applied once per room, so a later change from the session menu sticks.
import type { Command, SessionState } from "@plural/client";
import { useEffect } from "react";
import { usePreferences } from "~/state/preferences";

const KEY = "plural.desktop.chatModeApplied";

function applied(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

function markApplied(room: string): void {
  // Keep the newest few hundred rooms; older ones are long settled.
  const rooms = [...applied(), room].slice(-300);
  try {
    localStorage.setItem(KEY, JSON.stringify(rooms));
  } catch {
    // Worst case the default is offered again next time, and only to an empty session.
  }
}

export function useDefaultChatMode(room: string, state: SessionState, isHost: boolean, online: boolean, send: (command: Command) => void): void {
  const { chatMode } = usePreferences();
  // Fresh means nobody has said anything yet; an older session keeps the mode it already has.
  const fresh = state.chat.length === 0 && state.transcript.length === 0 && state.run === null;
  useEffect(() => {
    if (!isHost || !online || applied().has(room)) return;
    markApplied(room);
    if (fresh && state.chat_mode !== chatMode) send({ type: "session.set_chat_mode", mode: chatMode });
  }, [room, isHost, online]);
}
