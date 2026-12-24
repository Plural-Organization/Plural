// What the agent's `task_change`, `file_note`, `channel_send` and `inbox_answer` ask to do in the person's name
// (ADR 0063), read from the call's arguments. What a number or an id stands for is read from what earlier calls of
// the session showed (plural/agent/tools/extra/team_tasks.py, team_files.py, own_inbox.py).
import type { FeedItem, ToolCallView } from "@plural/client";
import { FILE_SCHEME, namedFiles } from "~/lib/files";
import { addedTasks } from "~/lib/taskCalls";

export const TASK_ACTS = ["now", "later", "accept", "done", "drop", "reopen", "give_back", "resume", "ask_review", "reviewed", "archive", "restore"] as const;
export type TaskAct = (typeof TASK_ACTS)[number];

export type AskedAct =
  | { kind: "task"; /** "t12"; null for the task this session was started for. */ task: string | null; channel: string | null; act: TaskAct; person: string | null }
  | { kind: "rewrite"; task: string | null; channel: string | null; title: string | null; text: string | null }
  | { kind: "note"; file: string; text: string | null; quote: string | null; closes: number }
  | { kind: "message"; /** Null for the channel the session is shown in. */ channel: string | null; text: string }
  | { kind: "answer"; item: string; verb: "answer" | "decline" | "done"; text: string };

const words = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const channelName = (value: unknown): string | null => words(value)?.replace(/^#/, "") ?? null;
/** Said, but not as a text: such a call is shown as it is. */
const odd = (value: unknown): boolean => value !== undefined && value !== null && typeof value !== "string";

/** Null when the arguments are not all known here: the call is then shown raw, with nothing left out. */
export function askedAct(call: Pick<ToolCallView, "name" | "args">): AskedAct | null {
  switch (call.name) {
    case "task_change": {
      const { task, channel, act, person, title, text, ...unknown } = call.args;
      if (Object.keys(unknown).length > 0 || [task, channel, act, person, title, text].some(odd)) return null;
      const at = { task: words(task), channel: channelName(channel) };
      const written = words(title) !== null || words(text) !== null;
      if (words(act) === null) return written && words(person) === null ? { kind: "rewrite", ...at, title: words(title), text: words(text) } : null;
      const known = TASK_ACTS.find((item) => item === act);
      if (known === undefined || written || (known === "ask_review") !== (words(person) !== null)) return null;
      return { kind: "task", ...at, act: known, person: words(person)?.replace(/^@/, "") ?? null };
    }
    case "file_note": {
      const { file, text, quote, close, ...unknown } = call.args;
      const closes = close === undefined || close === null ? 0 : Array.isArray(close) ? close.length : null;
      const id = words(file)?.replace(FILE_SCHEME, "");
      if (Object.keys(unknown).length > 0 || [text, quote].some(odd) || id === undefined || closes === null || (words(text) === null && closes === 0)) return null;
      return { kind: "note", file: id, text: words(text), quote: words(quote), closes };
    }
    case "channel_send": {
      const { channel, text, ...unknown } = call.args;
      const said = words(text);
      return Object.keys(unknown).length > 0 || odd(channel) || said === null ? null : { kind: "message", channel: channelName(channel), text: said };
    }
    case "inbox_answer": {
      const { item, verb = "answer", text, ...unknown } = call.args;
      const [id, said] = [words(item), words(text)];
      if (Object.keys(unknown).length > 0 || id === null || said === null || (verb !== "answer" && verb !== "decline" && verb !== "done")) return null;
      return { kind: "answer", item: id, verb, text: said };
    }
    default:
      return null;
  }
}

const results = (items: readonly FeedItem[], tools: RegExp): string[] => items.flatMap((item) => (item.kind === "tool" && item.status === "ok" && tools.test(item.call.name) ? [item.output] : []));

/** The title of a task by its number; null when the session did not see it, or saw tasks of two channels under it. */
export function taskTitle(items: readonly FeedItem[], task: string, channel: string | null): string | null {
  const seen = results(items, /^task_/).flatMap(addedTasks).filter((item) => (`t${item.number}` === task || item.id === task) && (channel === null || item.channel === channel.split("/").at(-1)));
  return new Set(seen.map((item) => item.id)).size === 1 ? seen.at(-1)!.title : null;
}

export const fileName = (items: readonly FeedItem[], id: string): string | null => results(items, /^file_/).flatMap(namedFiles).filter((file) => file.id === id).at(-1)?.name ?? null;

/** What waits in the inbox under this id, as `inbox_list` showed it. */
export function inboxLine(items: readonly FeedItem[], id: string): { from: string; text: string } | null {
  for (const output of results(items, /^inbox_list$/).reverse()) {
    const lines = output.split("\n");
    const at = lines.findIndex((line) => line.startsWith("## ") && line.endsWith(` · ${id}`));
    if (at === -1) continue;
    const from = / from (.+) · [^·]+$/.exec(lines[at]!)?.[1];
    if (from === undefined) return null;
    const rest = lines.slice(at + 1);
    const end = rest.findIndex((line) => !line.startsWith(">"));
    return { from, text: (end === -1 ? rest : rest.slice(0, end)).map((line) => line.replace(/^> ?/, "")).join("\n") };
  }
  return null;
}
