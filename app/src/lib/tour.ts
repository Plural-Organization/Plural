// The walk through the workspace after the first setup: which part of the window each step lights, in what
// order, where its card goes, and whether this computer has seen it. Steps point at `data-tour` marks; a step
// whose mark is not on screen (no organization yet, a hidden sidebar) is passed over.

export type TourPlacement = "top" | "bottom" | "left" | "right";
export type TourTarget = "orgs" | "new" | "sidebar" | "mission" | "activity" | "settings";

export interface TourStep {
  id: string;
  /** The `data-tour` mark the step lights; null puts the card in the middle with nothing lit. */
  target: TourTarget | null;
  placement: TourPlacement;
  title: string;
  body: string;
}

export const TOUR: TourStep[] = [
  { id: "welcome", target: null, placement: "bottom", title: "Welcome to Plural", body: "Your team and its agents work here together. Here is what is where; it takes under a minute." },
  { id: "orgs", target: "orgs", placement: "right", title: "Your organizations", body: "My sessions, at the top, is what runs on this computer. Under it are your teams; the + creates or joins one." },
  { id: "new", target: "new", placement: "right", title: "Start a session", body: "Pick a project folder and an agent. Share the session to a channel or send its link: a guest needs nothing installed." },
  { id: "sidebar", target: "sidebar", placement: "right", title: "Sessions and channels", body: "Your projects and their sessions live here. In an organization you see its channels: each has a chat, topics, context pages and the sessions shared to it." },
  { id: "mission", target: "mission", placement: "right", title: "Mission control", body: "Every session at a glance: what each agent is doing, and what is waiting for you." },
  { id: "activity", target: "activity", placement: "bottom", title: "Notifications", body: "People: messages, mentions and invites. Work: approvals, questions and tasks from colleagues. Yellow means an agent is waiting for you." },
  { id: "settings", target: "settings", placement: "right", title: "Settings", body: "Your agent, AI providers, connectors and chat apps. A dot here means a new version of Plural is out." },
  { id: "done", target: null, placement: "bottom", title: "You are all set", body: "Open a project folder and ask the agent something. This tour is in Settings, under About." },
];

/** Keys worth knowing, on the last step. */
export const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: "⌘N", label: "New session" },
  { keys: "⌘K", label: "Search" },
  { keys: "⌘B", label: "Show or hide the sidebar" },
  { keys: "⌘⇧M", label: "Mission control" },
];

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** The part of `box` that shows through every box it is clipped by: a mark inside a scrolled list is lit only where it is seen. */
export function clip(box: Box, clips: readonly Box[]): Box {
  let top = box.top;
  let left = box.left;
  let bottom = box.top + box.height;
  let right = box.left + box.width;
  for (const edge of clips) {
    top = Math.max(top, edge.top);
    left = Math.max(left, edge.left);
    bottom = Math.min(bottom, edge.top + edge.height);
    right = Math.min(right, edge.left + edge.width);
  }
  return { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

const GAP = 14;
const EDGE = 12;
const OPPOSITE = { top: "bottom", bottom: "top", left: "right", right: "left" } as const;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

/** Where the card goes beside the lit box: on the asked side, on the other when it does not fit there, always inside the window. */
export function place(box: Box, placement: TourPlacement, card: { width: number; height: number }, view: { width: number; height: number }): { top: number; left: number } {
  const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const at = (side: TourPlacement) =>
    side === "right"
      ? { left: box.left + box.width + GAP, top: middle.y - card.height / 2 }
      : side === "left"
        ? { left: box.left - GAP - card.width, top: middle.y - card.height / 2 }
        : side === "bottom"
          ? { top: box.top + box.height + GAP, left: middle.x - card.width / 2 }
          : { top: box.top - GAP - card.height, left: middle.x - card.width / 2 };
  const fits = (side: TourPlacement, spot: { top: number; left: number }) =>
    side === "right" ? spot.left + card.width <= view.width - EDGE : side === "left" ? spot.left >= EDGE : side === "bottom" ? spot.top + card.height <= view.height - EDGE : spot.top >= EDGE;
  let spot = at(placement);
  if (!fits(placement, spot)) {
    const other = at(OPPOSITE[placement]);
    if (fits(OPPOSITE[placement], other)) spot = other;
  }
  return { left: clamp(spot.left, EDGE, view.width - EDGE - card.width), top: clamp(spot.top, EDGE, view.height - EDGE - card.height) };
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const KEY = "plural.desktop.tour";

function storage(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** Whether this computer took the tour, skipped it, or was set up before it existed. A browser that keeps nothing counts as seen. */
export function tourSeen(store: Store | null = storage()): boolean {
  try {
    return store === null || store.getItem(KEY) !== null;
  } catch {
    return true;
  }
}

export function markTour(how: "done" | "skipped" | "returning", store: Store | null = storage()): void {
  try {
    store?.setItem(KEY, how);
  } catch {
    // Only decides whether the tour shows again.
  }
}

/** Read once when the app starts: someone who finished setup before the tour existed is not new and is not shown it. */
export function adoptTour(onboarded: boolean, store: Store | null = storage()): void {
  if (onboarded && !tourSeen(store)) markTour("returning", store);
}
