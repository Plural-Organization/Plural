// Where one open session sits in the main area. A channel can lie over the session on screen: it stays
// drawn under the channel but is inert, so it takes no focus and no bare y/n meant as an answer.
import type { ReactNode } from "react";

/** Whether a channel is drawn over the main area: one is chosen and nothing else (settings, Mission control) covers it. */
export function channelCovers(chatAt: unknown, channelFound: boolean, settingsOpen: boolean, mission: boolean): boolean {
  return chatAt !== null && channelFound && !settingsOpen && !mission;
}

export function SessionSlot({ shown, covered, children }: { shown: boolean; covered: boolean; children: ReactNode }) {
  const inert = shown && covered;
  return (
    // `isolate`: the session's own layers (its details panel sits at z-30) stay inside it, so a channel
    // drawn over the session at z-20 is never pierced by them.
    <div className={shown ? "isolate flex min-h-0 flex-1 animate-fade-in flex-col" : "hidden"} inert={inert || undefined} aria-hidden={inert || undefined}>
      {children}
    </div>
  );
}
