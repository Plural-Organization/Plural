// A channel's tasks as the screens need them (ADR 0057): which part of the list each one is in, what this person
// may do with it, and the text shown so that nothing in it is hidden. The hub decides; this only keeps a button
// that would be refused off the screen.
import type { ProjectRepo, TaskChoice, TaskStart, TeamTask } from "@plural/client";
import { folderName } from "~/platform";

export type TaskMode = TaskStart["mode"];
type Verb = TaskChoice["verb"];

export interface TaskSections {
  /** Waits for this person to answer. */
  offered: TeamTask[];
  working: TeamTask[];
  next: TeamTask[];
  /** Work this person was asked to look at. */
  asked: TeamTask[];
  review: TeamTask[];
  /** Suggested by an agent or an event; nobody has said yes to it. */
  proposed: TeamTask[];
}

/** The handover of its work that nobody has answered yet. */
export const waitingHandoff = (task: TeamTask) => (task.handoff?.waits === true ? task.handoff : null);

/** Whether this person may go on with work that is handed over: to them, or to whoever takes it first. */
export function handedTo(task: TeamTask, me: string): boolean {
  const handoff = waitingHandoff(task);
  return handoff !== null && (handoff.to == null || handoff.to === me) && task.taken_by !== me;
}

/** Whether it waits for this person's own answer: offered to them, or its work handed to them. */
export const asksMe = (task: TeamTask, me: string): boolean => (waitingHandoff(task) === null ? task.state === "open" && task.offered_to === me : waitingHandoff(task)?.to === me);

export function sectionsOf(tasks: readonly TeamTask[], me: string): TaskSections {
  const sections: TaskSections = { offered: [], working: [], next: [], asked: [], review: [], proposed: [] };
  for (const task of tasks) {
    if (asksMe(task, me)) sections.offered.push(task);
    else if (handedTo(task, me)) sections.next.push(task);
    else if (task.state === "taken") sections.working.push(task);
    else if (task.state === "review") (task.reviewer === me ? sections.asked : sections.review).push(task);
    else if (task.state === "proposed") sections.proposed.push(task);
    else if (task.state === "open") sections.next.push(task);
  }
  // What this person has in hand comes before what others do.
  for (const list of [sections.working, sections.review]) list.sort((a, b) => Number(b.taken_by === me) - Number(a.taken_by === me));
  return sections;
}

const closed = (task: TeamTask) => task.state === "done" || task.state === "dropped";

/** Its text may be changed: by any member, until it is closed. */
export const mayEdit = (task: TeamTask): boolean => !closed(task);

/** Whether the hub would take `verb` on this task from this person. */
export function may(verb: Verb, task: TeamTask, me: string, manages: boolean): boolean {
  if (task.archived_at != null) return verb === "restore";
  const free = task.state === "open" || task.state === "proposed";
  const working = task.state === "taken" || task.state === "review";
  const own = task.taken_by === me;
  switch (verb) {
    case "open":
      return task.state === "proposed";
    case "offer":
      return task.state === "open";
    case "decline":
      return asksMe(task, me);
    case "take":
      return (working && handedTo(task, me)) || (task.state === "open" && (task.waits_for?.length ?? 0) === 0);
    case "hand_over":
      return working && own;
    case "keep":
      return working && own && waitingHandoff(task) !== null;
    case "take_over":
      return working && !own && manages;
    case "untake":
      return false;
    case "give_back":
      return working && (own || manages);
    case "review":
      return task.state === "taken" && own && (task.repo == null || task.branch != null || task.pull_request != null);
    case "resume":
    case "ask_review":
      return task.state === "review" && own;
    case "reviewed":
      return task.state === "review" && task.reviewer === me;
    case "done":
      return working || task.state === "open";
    case "drop":
      return !closed(task) && (task.created_by === me || own || manages || (task.state === "proposed" && task.trigger != null));
    case "reopen":
      return closed(task);
    case "move":
    case "archive":
      return free;
    case "restore":
      return false;
  }
}

/** What happened to a task of this person's, for the news of their inbox: words with {name} and {title}. */
export function newsText(task: TeamTask): string | null {
  switch (task.last_verb) {
    case "take":
      return task.last_from != null ? "{name} took over “{title}” with your note" : "{name} took “{title}”";
    case "take_over":
      return "{name} took over “{title}” as an admin";
    case "decline":
      return "{name} will not take “{title}”";
    case "give_back":
      return "{name} gave back “{title}”";
    case "review":
      return "{name} sent “{title}” for review";
    case "reviewed":
      return "{name} looked at “{title}”";
    case "done":
      return "“{title}” is done";
    case "drop":
      return "{name} dropped “{title}”";
    default:
      return null;
  }
}

/** "PR 412" of a link to a pull request on GitHub, or null. */
export const pullName = (url: string | null | undefined): string | null => {
  const number = /\/pull\/([0-9]+)$/.exec(url ?? "")?.[1];
  return number === undefined ? null : `PR ${number}`;
};

/** The name people call a repository by: the last part of its remote. */
export const repoName = (repo: string): string => repo.slice(repo.lastIndexOf("/") + 1);

// Each part has something besides dots. Written so that a part is matched in one way only: the wire's own
// pattern (RepoId) says the same, but takes exponential time in an engine that goes back.
const REPO = /^[a-z0-9.-]+(:[0-9]+)?(\/\.*[a-z0-9_~-][a-z0-9._~-]*)+$/;

/** What was typed or pasted for a repository, as the hub names it (`host/owner/name`); null when it is not one. */
export function repoId(typed: string): string | null {
  let text = typed.trim().toLowerCase();
  // git@github.com:acme/shop.git
  const scp = /^(?:[^@/\s]+@)?([a-z0-9.-]+):(?![0-9]+\/)([^\s]+)$/.exec(text);
  if (!text.includes("://") && scp !== null) text = `${scp[1]}/${scp[2]}`;
  text = text.replace(/^[a-z+]+:\/\//, "").replace(/^[^@/\s]*@/, "").replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/\.git$/, "");
  // "acme/shop" alone is GitHub's, as everywhere people write it so.
  if (/^[a-z0-9_-]+\/[a-z0-9._-]+$/.test(text)) text = `github.com/${text}`;
  return text.length <= 300 && REPO.test(text) && text.slice(0, text.indexOf("/")).includes(".") ? text : null;
}

/** The branch a task's own is cut from, or null for the remote's main one. */
export const baseOf = (repos: readonly ProjectRepo[] | undefined, repo: string | null | undefined): string | null => repos?.find((item) => item.id === repo)?.base ?? null;

/** The folder this person's clone is probably in: the one used last, or one called as the repository is. */
/** Whether there is a colleague's work to read: this person has their own in its session. */
export const readable = (task: TeamTask, me: string): boolean => task.state === "review" && task.archived_at == null && task.repo != null && task.branch != null && task.taken_by !== me;

export function likelyFolder(repo: string, used: string | undefined, folders: readonly string[]): string | null {
  if (used !== undefined) return used;
  return folders.find((folder) => folderName(folder).toLowerCase() === repoName(repo)) ?? null;
}

export interface Piece {
  text: string;
  /** It stands for a character that would not be seen. */
  hidden: boolean;
}

// Control, format, unassigned and private characters, separators that look like nothing, and letters drawn blank.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Cs}\u2028\u2029\u00ad\u034f\u115f\u1160\u17b4\u17b5\u3164\uffa0\u{fe00}-\u{fe0f}\u{e0100}-\u{e01ef}]/u;
const JOINS = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\ufe0f/u;

/**
 * The text in pieces, each character that would not be seen standing as its code: a person takes what they have
 * read, so nothing in it may hide. What only joins or colors an emoji is part of a picture that is seen.
 */
export function shownText(text: string): Piece[] {
  const pieces: Piece[] = [];
  const add = (part: string, hidden: boolean) => {
    const last = pieces[pieces.length - 1];
    if (last !== undefined && !hidden && !last.hidden) last.text += part;
    else pieces.push({ text: part, hidden });
  };
  const all = [...text.replace(/\r\n/g, "\n")];
  all.forEach((character, at) => {
    const before = all[at - 1] ?? "";
    const emoji = (character === "\ufe0f" && !UNSEEN.test(before) && before !== "" && !/\s/.test(before)) || (character === "\u200d" && JOINS.test(before) && JOINS.test(all[at + 1] ?? ""));
    if (character === "\n" || character === "\t" || emoji || !UNSEEN.test(character)) add(character, false);
    else add(`U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`, true);
  });
  return pieces;
}

/** What the hub takes for a task, in characters as it counts them. */
export const MAX_TITLE = 200;
export const MAX_TEXT = 8000;

export const lengthOf = (text: string): number => [...text.trim()].length;

/** Whether there is anything in it that can be seen: spaces and characters drawn as nothing are not a title. */
export const hasWords = (text: string): boolean => shownText(text).some((piece) => !piece.hidden && /\S/.test(piece.text));

/** The session here that was made for a task last: one that came back has an older one too, which holds what it was then. A room's id begins with when it was made. */
export const lastRoomOf = (task: string, sessions: readonly { room: string; worktree?: { task?: string } }[]): string | null =>
  sessions.reduce<string | null>((last, { room, worktree }) => (worktree?.task === task && (last === null || room > last) ? room : last), null);

const CHOICES = "plural.tasks.clones";

/** What this person last chose for a repository on this computer: their clone, and what the agent may do unasked. */
export interface CloneChoice {
  folder: string;
  mode: TaskMode;
}

export const TASK_MODES: readonly TaskMode[] = ["sandbox", "default", "accept_edits", "auto"];

function choices(): Record<string, CloneChoice> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(CHOICES) ?? "{}");
    return kept !== null && typeof kept === "object" ? (kept as Record<string, CloneChoice>) : {};
  } catch {
    return {};
  }
}

export function cloneChoice(repo: string): CloneChoice | null {
  const kept = choices()[repo];
  return typeof kept?.folder === "string" && TASK_MODES.includes(kept.mode) ? kept : null;
}

export function rememberClone(repo: string, choice: CloneChoice): void {
  try {
    localStorage.setItem(CHOICES, JSON.stringify({ ...choices(), [repo]: choice }));
  } catch {
    // Asked again next time.
  }
}
