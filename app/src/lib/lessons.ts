// The lessons in Settings → Learning, in two parts: working alone and working with a team. Each step points at a
// real button by its `data-tour` mark and says where it is; components/Guide.tsx shows it, the app opens the place.
import { createContext } from "react";
import type { Side } from "./tour";

export type Part = "solo" | "team";
/**
 * Where a step's button is: the app's own lists, an organization, an open session with nothing over its chat, the
 * people or the changes in its panel, the panel for its plus, or the page of plans in Settings.
 */
export type Place = "home" | "organization" | "session" | "people" | "changes" | "tools" | "plans";

/** The place of the step on now, a new object for each step: the open session brings it on the screen itself. */
export const LessonPlace = createContext<{ place: Place } | null>(null);

/** Said instead of the step while its button is missing, beside the first of `at` that is there. */
export interface Wait {
  title: string;
  text: string;
  at: { mark: string; side: Side }[];
}

export interface LessonStep {
  mark: string;
  at: Place;
  side: Side;
  title: string;
  text: string;
  /** What to do first while the button is not on the screen: the first of them with something to point at. */
  wait?: Wait[];
  /** Pressing its button brings what the next step is about, so the lesson goes on by itself. */
  opens?: boolean;
  when?: (who: Learner) => boolean;
}

export interface Lesson {
  id: string;
  part: Part;
  title: string;
  note: string;
  /** Its steps are about a computer that runs agents. */
  hosts?: boolean;
  steps: LessonStep[];
}

/** What decides which lessons and steps make sense for this person. */
export interface Learner {
  /** This computer runs agents; a phone does not. */
  hosts: boolean;
  /** The desktop app: a page in a browser has no terminal and does not read the changes in a folder. */
  desktop: boolean;
  organizations: number;
  /** Owns or runs an organization. */
  manages: boolean;
}

const OPEN_SESSION: Wait = { title: "First open a session", text: "Press here, and we go on in it.", at: [{ mark: "session", side: "right" }, { mark: "new", side: "right" }] };
const OPEN_ORGANIZATION: Wait = { title: "First choose an organization", text: "Choose one here or create it with the plus, and we go on there.", at: [{ mark: "orgs", side: "right" }] };
const RUN_ORGANIZATION: Wait = { title: "First choose an organization you run", text: "Or create one with the plus: only those who run it can invite.", at: [{ mark: "orgs", side: "right" }] };
const OPEN_PEOPLE: Wait = { title: "First open the people of the session", text: "They are a tab of the panel beside the chat.", at: [{ mark: "people-tab", side: "bottom" }, { mark: "details", side: "bottom" }] };
const OPEN_CHANGES: Wait = { title: "First open the changes", text: "They are the first tab of the panel beside the chat.", at: [{ mark: "changes-tab", side: "bottom" }, { mark: "details", side: "bottom" }] };
const OPEN_PANEL: Wait = { title: "First open the panel beside the chat", text: "This button shows it.", at: [{ mark: "details", side: "bottom" }] };
const PICK_PLAN: Wait = { title: "First choose an organization you run", text: "Its people show beside it.", at: [{ mark: "plans-list", side: "right" }] };

export const LESSONS: Lesson[] = [
  {
    id: "places",
    part: "solo",
    title: "What is where",
    note: "Four places for every day",
    steps: [
      { mark: "sidebar", at: "home", side: "right", title: "Projects and sessions", text: "Each task lives in a session of its own, under the folder of its project." },
      { mark: "mission", at: "home", side: "right", title: "Mission control", text: "All agents at once: what each one is doing and which one is waiting for you." },
      { mark: "activity", at: "home", side: "bottom", title: "Notifications", text: "Messages from people and questions from agents. A number means an agent is waiting for you." },
      { mark: "settings", at: "home", side: "right", title: "Settings", text: "Your agent, your plans and all these lessons are here." },
    ],
  },
  {
    id: "task",
    part: "solo",
    title: "The first task for an agent",
    note: "Start a session and say what is needed",
    hosts: true,
    steps: [
      { mark: "new", at: "home", side: "right", title: "Start a session", text: "Press here and choose the folder of your project. The agent works in it." },
      { mark: "composer", at: "session", side: "top", title: "Say what to do", text: "In your own words, like to a colleague. Send it, and the agent begins.", wait: [OPEN_SESSION] },
      { mark: "rights", at: "session", side: "top", title: "Decide what it may do", text: "Before a risky step the agent asks you. Here you choose what it may do without asking.", wait: [OPEN_SESSION] },
    ],
  },
  {
    id: "result",
    part: "solo",
    title: "See what came out",
    note: "Everything is beside the chat",
    hosts: true,
    steps: [
      { mark: "changes", at: "changes", side: "left", title: "What changed", text: "Here you see what the agent added and removed in the files.", wait: [OPEN_CHANGES, OPEN_SESSION], when: (who) => who.desktop },
      { mark: "tools", at: "tools", side: "left", title: "The site, the terminal, the board", text: "The plus opens them beside the chat, each in a tab of its own.", wait: [OPEN_PANEL, OPEN_SESSION] },
    ],
  },
  {
    id: "link",
    part: "solo",
    title: "Show your work to someone",
    note: "One link, nothing to install",
    hosts: true,
    steps: [
      { mark: "link", at: "session", side: "bottom", title: "One link is enough", text: "Whoever opens it watches the session for 24 hours and can ask to write.", wait: [OPEN_SESSION] },
      { mark: "invites", at: "session", side: "bottom", title: "Let them write at once", text: "Here is an invite for one person, who can write to the agent straight away.", wait: [OPEN_SESSION] },
    ],
  },
  {
    id: "organization",
    part: "team",
    title: "Set up a team",
    note: "Create an organization, invite people",
    steps: [
      { mark: "orgs", at: "home", side: "right", title: "Your organizations", text: "An organization is your team. The plus creates a new one or joins one you were invited to." },
      { mark: "invite", at: "organization", side: "bottom", title: "Invite people", text: "Send them the link. Members share their own sessions, guests watch and help for free.", wait: [RUN_ORGANIZATION] },
    ],
  },
  {
    id: "channel",
    part: "team",
    title: "Show a session to the team",
    note: "A channel is one subject of work",
    steps: [
      { mark: "channels", at: "organization", side: "right", title: "Channels", text: "Each has a chat, pages and the sessions the team sees live.", wait: [OPEN_ORGANIZATION] },
      { mark: "new", at: "organization", side: "right", title: "A session in a channel", text: "Start a session and choose its channel. The team sees it live and can step in.", wait: [OPEN_ORGANIZATION], when: (who) => who.hosts },
    ],
  },
  {
    id: "handover",
    part: "team",
    title: "Hand a task to a colleague",
    note: "Together with all its history",
    hosts: true,
    steps: [
      { mark: "details", at: "session", side: "bottom", title: "Open the panel of the session", text: "Its People tab shows everyone who is in the session now.", wait: [OPEN_SESSION], opens: true },
      { mark: "people", at: "people", side: "left", title: "Give it to a colleague", text: "When they are in the session, choose “Hand over the host” in the menu beside their name. It goes on at their computer, with their agent.", wait: [OPEN_PEOPLE, OPEN_SESSION] },
    ],
  },
  {
    id: "plans",
    part: "team",
    title: "Plans of your organizations",
    note: "Who pays, how much and for whom",
    steps: [
      { mark: "plans", at: "plans", side: "right", title: "All plans are here", text: "Each organization has a plan of its own, and its owner pays for it." },
      { mark: "plans-total", at: "plans", side: "bottom", title: "What you pay in all", text: "Only for the organizations you own, with the date of the next charge.", when: (who) => who.organizations > 0 },
      { mark: "plans-list", at: "plans", side: "right", title: "Choose an organization", text: "Beside it you see its plan, its price and until when it is paid.", when: (who) => who.organizations > 0 },
      { mark: "plans-people", at: "plans", side: "top", title: "Who is paid for", text: "Members are paid for, guests are free. Here you change who is who.", wait: [PICK_PLAN], when: (who) => who.manages },
      { mark: "plans-price", at: "plans", side: "top", title: "Work out the price", text: "Add members and see what it costs. Up to three there is nothing to pay.", when: (who) => who.organizations === 0 },
    ],
  },
];

/** The lessons for this person, each with the steps that make sense for them. */
export function lessonsFor(who: Learner): Lesson[] {
  return LESSONS.filter((lesson) => who.hosts || lesson.hosts !== true).map((lesson) => ({ ...lesson, steps: lesson.steps.filter((step) => step.when?.(who) ?? true) }));
}

/** The step to go on with when `wait` is skipped: the next that does not need it too. Null: none. */
export function afterWait(steps: readonly LessonStep[], index: number, wait: Wait): number | null {
  const next = steps.findIndex((step, at) => at > index && step.wait?.includes(wait) !== true);
  return next === -1 ? null : next;
}

/** The lesson that follows: the next not done yet, or simply the next for someone who repeats them all. */
export function lessonAfter(lessons: readonly Lesson[], id: string, done: readonly string[]): Lesson | null {
  const rest = lessons.slice(lessons.findIndex((lesson) => lesson.id === id) + 1);
  const repeats = lessons.every((lesson) => done.includes(lesson.id));
  return rest.find((lesson) => repeats || !done.includes(lesson.id)) ?? null;
}

/** Where going through all of them begins. */
export function firstLesson(lessons: readonly Lesson[], done: readonly string[]): Lesson | null {
  return lessons.find((lesson) => !done.includes(lesson.id)) ?? lessons[0] ?? null;
}

type Store = Pick<Storage, "getItem" | "setItem">;
const KEY = "plural.lessons.done";

export function lessonsDone(store: Store = localStorage): string[] {
  try {
    const saved: unknown = JSON.parse(store.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function finishLesson(id: string, store: Store = localStorage): void {
  try {
    store.setItem(KEY, JSON.stringify([...new Set([...lessonsDone(store), id])]));
  } catch {
    // Only the tick is lost.
  }
}
