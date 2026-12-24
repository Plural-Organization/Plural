// What the agent's `task_create` asks to add, and what it added (ADR 0057): read from the call's arguments
// and from the headings of its result (plural/agent/tools/extra/team_tasks.py).
import type { ToolCallView } from "@plural/client";

export const CREATE_TASKS = "task_create";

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
