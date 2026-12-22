// The choices a room offers its host that more than one screen words. Typed against the protocol, so a new mode
// in the protocol is a compile error here until it has words.
import type { BriefingSharing } from "@plural/client";

/** Who may ask this session what it is doing (a briefing), in the order the menu shows them. */
export const BRIEFING_CHOICES: { id: BriefingSharing; label: string; short: string }[] = [
  { id: "off", label: "Nobody can ask", short: "Nobody" },
  { id: "ask", label: "I decide each time", short: "I decide" },
  { id: "team", label: "My organization gets them at once", short: "Organization" },
];

const COVERED: Record<BriefingSharing, true> = { off: true, ask: true, team: true };
export const BRIEFING_IDS = Object.keys(COVERED) as BriefingSharing[];
