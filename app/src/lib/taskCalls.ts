// What the agent's `task_create` and `task_attach` ask to add, and what they added (ADR 0057): read from the call's arguments
// and from the headings of its result (plural/agent/tools/extra/team_tasks.py).
import type { ToolCallView } from "@plural/client";

export const CREATE_TASKS = "task_create";
export const ATTACH_FILES = "task_attach";

export interface AskedTask {
  title: string;
  text: string;
  repository: string | null;
  offerTo: string | null;
  now: boolean;
  after: string[];
  /** Paths on this computer: what is in them goes out too. */
  files: string[];
}

export interface AskedTasks {
  /** Null for the channel the session is shown in. */
  channel: string | null;
  tasks: AskedTask[];
}

const words = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

/** Null when the arguments are not the ones known here: the call is then shown as it is, with nothing left out. */
export function askedTasks(call: Pick<ToolCallView, "name" | "args">): AskedTasks | null {
  const list = call.args["tasks"];
  if (call.name !== CREATE_TASKS || !Array.isArray(list) || list.length === 0) return null;
  const tasks: AskedTask[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const { title, text, repository, offer_to, now, after, files, ...unknown } = item as Record<string, unknown>;
    if (Object.keys(unknown).length > 0 || typeof title !== "string" || typeof text !== "string") return null;
    tasks.push({ title, text, repository: words(repository), offerTo: words(offer_to)?.replace(/^@/, "") ?? null, now: now === true, after: Array.isArray(after) ? after.map(String) : [], files: Array.isArray(files) ? files.map(String) : [] });
  }
  return { channel: words(call.args["channel"])?.replace(/^#/, "") ?? null, tasks };
}

export interface AskedFiles {
  /** "t12"; null for the task this session was started for. */
  task: string | null;
  channel: string | null;
  files: string[];
}

/** The files `task_attach` asks to send; null, as above, when there is more in the call than is known here. */
export function askedFiles(call: Pick<ToolCallView, "name" | "args">): AskedFiles | null {
  const { files, task, channel, ...unknown } = call.args;
  if (call.name !== ATTACH_FILES || Object.keys(unknown).length > 0 || !Array.isArray(files) || files.length === 0 || !files.every((path) => typeof path === "string")) return null;
  return { files, task: words(task), channel: words(channel)?.replace(/^#/, "") ?? null };
}

export interface AddedTask {
  id: string;
  number: number;
  title: string;
  channelId: string;
  channel: string;
}

const HEADING = /^## (.+?) · task ([A-Za-z0-9_-]+) · t(\d+) · in ([A-Za-z0-9_-]+) #(.+)$/gm;

export function addedTasks(output: string): AddedTask[] {
  return [...output.matchAll(HEADING)].map((match) => ({ title: match[1]!, id: match[2]!, number: Number(match[3]), channelId: match[4]!, channel: match[5]! }));
}
