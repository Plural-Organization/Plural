// The first run as chapters: which screens a person goes through for the way they said they will work, and
// where they are, kept while signing in takes the page away and back. No React here: the screens are in
// components/setup/Onboarding.tsx.
import { ONBOARDING_STEPS } from "./analytics-schema";

export type Step = (typeof ONBOARDING_STEPS)[number];
/** How the person said they will work; null until they said. */
export type Path = "solo" | "team" | "invited" | null;
/** Where the first run opens: from the start, only what is missing, or the chapters about a team. */
export type Entry = "welcome" | "engine" | "team";
export type Chapter = "solo" | "team" | "plan";

const CHAPTER: Partial<Record<Step, Chapter>> = { engine: "solo", ai: "solo", try: "solo", map: "solo", team: "team", live: "team", create: "team", plan: "plan" };

export interface Needs {
  /** The engine is not there yet, so its screen shows. */
  engine: boolean;
  /** This Plural has organizations, so one can be made on the way. */
  hub: boolean;
  /** Someone invited can come in without the engine: a browser lets them be a guest. */
  guest: boolean;
}

export function stepsFor(path: Path, entry: Entry, needs: Needs): Step[] {
  if (entry === "engine") return ["engine"];
  if (entry === "team") return ["team", "live", "plan"];
  const engine: Step[] = needs.engine ? ["engine"] : [];
  const solo: Step[] = [...engine, "ai", "try", "map"];
  if (path === "solo") return ["welcome", "fork", ...solo, "done"];
  if (path === "team") return ["welcome", "fork", ...solo, "team", "live", ...(needs.hub ? (["create"] as const) : []), "plan", "done"];
  if (path === "invited") return ["welcome", "fork", "invite", ...(needs.guest ? [] : engine), "done"];
  return ["welcome", "fork"];
}

export interface Progress {
  id: Chapter;
  /** Screens of this chapter, and how many of them are behind or open. */
  of: number;
  at: number;
}

/** The chapters of `steps` with how far each is, for the bar at the top; none on a screen outside them. */
export function chaptersOf(steps: readonly Step[], step: Step): Progress[] {
  if (CHAPTER[step] === undefined) return [];
  const here = steps.indexOf(step);
  const found: Progress[] = [];
  steps.forEach((item, index) => {
    const id = CHAPTER[item];
    if (id === undefined) return;
    let chapter = found.find((known) => known.id === id);
    if (chapter === undefined) found.push((chapter = { id, of: 0, at: 0 }));
    chapter.of += 1;
    if (index <= here) chapter.at += 1;
  });
  return found;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const KEY = "plural.onboarding.at";

const session = (): Store | null => {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
};

/** Signing in from a browser leaves the page: it comes back to the same screen. */
export function keepPlace(at: { path: Path; step: Step } | null, store: Store | null = session()): void {
  try {
    if (at === null) store?.removeItem(KEY);
    else store?.setItem(KEY, JSON.stringify(at));
  } catch {
    // It starts from the welcome again.
  }
}

export function keptPlace(store: Store | null = session()): { path: Path; step: Step } | null {
  try {
    const at = JSON.parse(store?.getItem(KEY) ?? "null") as { path: Path; step: Step } | null;
    if (at === null || !["solo", "team", "invited", null].includes(at.path)) return null;
    // Any needs: a screen that is not wanted any more is dealt with where the steps are known.
    return stepsFor(at.path, "welcome", { engine: true, hub: true, guest: false }).includes(at.step) ? at : null;
  } catch {
    return null;
  }
}
