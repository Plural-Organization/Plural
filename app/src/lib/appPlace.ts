// What the agent asked this app to open (`open_in_plural`, ADR 0064): which part of the app shows it, and until when.
import type { AppAsked } from "@plural/client";
import type { PanelTab } from "~/lib/panel";

/** Something the agent asked to open, with when it reached this app. */
export interface Opening {
  ask: AppAsked;
  at: number;
}

/** Places outside the session: the app itself goes there. */
export type OutsidePlace = "task" | "tasks" | "team_file" | "team_files" | "context" | "chat" | "inbox" | "settings";
const OUTSIDE: Record<OutsidePlace, true> = { task: true, tasks: true, team_file: true, team_files: true, context: true, chat: true, inbox: true, settings: true };
export const isOutside = (place: string): place is OutsidePlace => Object.hasOwn(OUTSIDE, place);

const TABS: Partial<Record<AppAsked["place"], PanelTab>> = { terminal: "terminal", preview: "preview", board: "board", changes: "changes", trace: "trace", people: "people", connectors: "mcp", skills: "skills", rules: "rules" };
/** The tab of the session's panel that is the place, if it is one. */
export const tabOf = (place: AppAsked["place"]): PanelTab | null => TABS[place] ?? null;

const FRESH_MS = 120_000;
/** Someone who comes back to the session later is not thrown somewhere by an old request. */
export const isFresh = (opening: Opening, now: number, /** When the last run ended: what waits for that counts from there. */ idleSince = 0): boolean => now - Math.max(opening.at, idleSince) < FRESH_MS;
