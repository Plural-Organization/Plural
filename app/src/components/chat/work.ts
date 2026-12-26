// How a block of an agent's tool calls reads: a verb for each call, one line for a finished turn,
// and the calls that say nothing (waiting, polling a background shell) left out.
import { t } from "~/i18n";

interface Call {
  name: string;
  args: Record<string, unknown>;
  subject?: string;
}

interface Step {
  call: Call;
  status: "running" | "ok" | "failed";
}

const VERBS: Record<string, [running: string, done: string]> = {
  bash: ["Running", "Ran"],
  shell: ["Running", "Ran"],
  run: ["Running", "Ran"],
  read: ["Reading", "Read"],
  edit: ["Editing", "Edited"],
  write: ["Writing", "Wrote"],
  grep: ["Searching", "Searched"],
  glob: ["Finding files", "Found files"],
  ls: ["Listing", "Listed"],
  remember: ["Remembering", "Remembered"],
  task_create: ["Adding a task", "Added a task"],
  task_attach: ["Attaching files to a task", "Attached files to a task"],
  task_hand_over: ["Handing a task over", "Handed a task over"],
  task_decline: ["Declining a task", "Declined a task"],
  task_list: ["Looking through the tasks", "Looked through the tasks"],
  file_list: ["Looking through the files", "Looked through the files"],
  file_read: ["Reading a team file", "Read a team file"],
  file_save: ["Saving a team file", "Saved a team file"],
  file_send: ["Sending a file", "Sent a file"],
  open_in_plural: ["Opening in Plural", "Opened in Plural"],
  task_change: ["Changing a task", "Changed a task"],
  file_note: ["Leaving a note on a file", "Left a note on a file"],
  channel_send: ["Writing to the channel", "Wrote to the channel"],
  inbox_list: ["Looking through the inbox", "Looked through the inbox"],
  inbox_answer: ["Answering from the inbox", "Answered from the inbox"],
  browser_open: ["Opening a page", "Opened a page"],
  browser_look: ["Looking at the page", "Looked at the page"],
  browser_act: ["Using the page", "Used the page"],
  tool_search: ["Looking for tools", "Looked for tools"],
  web_fetch: ["Fetching", "Fetched"],
  web_search: ["Searching the web", "Searched the web"],
};

/** The call's name as a verb in the tense of where it is, or the name itself for a tool without one. */
export function verb(name: string, running: boolean): string {
  const pair = VERBS[name];
  return pair ? t(pair[running ? 0 : 1]) : name;
}

const RUNNING = /^Running (\S+)(?: ([\s\S]*))?$/;

/** What a shared session is at, as its host tells the hub in English (host/hub.py): a request, a call, or the agent's own last words, which stay as they are. */
export function roomActivity(text: string): string;
export function roomActivity(text: string | null | undefined): string | null;
export function roomActivity(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  if (text === "Waits for an answer") return t("Waits for an answer");
  const call = /^Waits for approval: ([\s\S]+)$/.exec(text)?.[1];
  if (call !== undefined) return t("Waits for approval: {call}", { call });
  const [, name = "", subject = ""] = RUNNING.exec(text) ?? [];
  return name in VERBS ? `${verb(name, true)} ${subject}`.trim() : text;
}

// Calls of Claude Code and Codex that only wait on or poll another call, and the lists of steps,
// which stand above the message box.
const NOISE = new Set(["TaskStop", "TaskOutput", "BashOutput", "KillShell", "KillBash", "wait", "wait_agent", "write_stdin", "TodoWrite", "steps", "update_plan", "sleep"]);
const SLEEP = /^\s*sleep\s+[\d.]+\s*$/;

/** A call that says nothing to someone reading the session. */
export function isNoise(call: Call): boolean {
  if (NOISE.has(call.name)) return true;
  return call.name === "bash" && SLEEP.test(String(call.args["command"] ?? ""));
}

// -- other agents' calls -------------------------------------------------------------------------
// A session imported before the importer (storage/imports.py) knew a tool keeps that tool's own
// name: Claude Code's "MultiEdit", Codex's "apply_patch" or its code-mode "exec". They read here
// as the Plural tool that does the same, the way a new import writes them.

const SAME_AS: Record<string, string> = {
  Bash: "bash",
  exec_command: "bash",
  local_shell: "bash",
  Read: "read",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Write: "write",
  Grep: "grep",
  Glob: "glob",
  LS: "ls",
  WebFetch: "web_fetch",
  WebSearch: "web_search",
};

const INNER = /\btools\.(\w+)\s*\(/g;
const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

// A patch is found in a script's text wherever it sits: an argument, a constant, a template literal,
// or a shell's `apply_patch <<EOF`. One cut off before its end runs to the end.
const PATCH = /\*\*\* Begin Patch(?:[\s\S]*?\*\*\* End Patch|[\s\S]*$)/g;
// Calls inside a script that only wait on or poll another one.
const CODE_NOISE = new Set(["write_stdin", "wait", "wait_agent"]);

function unescape(code: string): string {
  return code.replace(/\\(.)/g, (_, char: string) => ESCAPES[char] ?? char);
}

/** The string literals given to `keys` in JavaScript object literals, in order. A key may be
 * written bare or quoted: `{cmd: "ls"}`, `{"cmd": "ls"}`. */
function jsValues(code: string, keys: string[]): string[] {
  const pattern = new RegExp(`(?:\\b|["'])(?:${keys.join("|")})["']?\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\`)`, "g");
  return [...code.matchAll(pattern)].map((match) => unescape(match[1]!.slice(1, -1)));
}

const PATCH_FILE = /^\*\*\* (Update|Add|Delete) File: (.+)$/;

/** The files a Codex `apply_patch` changes, and the change as a unified diff. The patch names no
 * line numbers, so each hunk says it starts at line 1; a deleted file shows no lines. */
export function patchDiff(patch: string): { files: string[]; diff: string } {
  const files: string[] = [];
  const out: string[] = [];
  let hunk: string[] = [];
  let kind = "";
  const closeHunk = () => {
    if (hunk.length === 0) return;
    const old = hunk.filter((line) => line.startsWith(" ") || line.startsWith("-")).length;
    const added = hunk.filter((line) => line.startsWith(" ") || line.startsWith("+")).length;
    out.push(`@@ -${old ? 1 : 0},${old} +${added ? 1 : 0},${added} @@`, ...hunk);
    hunk = [];
  };
  for (const line of patch.split("\n")) {
    const found = PATCH_FILE.exec(line);
    if (found) {
      closeHunk();
      kind = found[1]!;
      const path = found[2]!.trim();
      files.push(path);
      out.push(kind === "Add" ? "--- /dev/null" : `--- a/${path}`, kind === "Delete" ? "+++ /dev/null" : `+++ b/${path}`);
    } else if (line.startsWith("*** Move to: ") && files.length > 0) {
      out[out.length - 1] = `+++ b/${line.slice("*** Move to: ".length).trim()}`;
    } else if (line.startsWith("@@")) {
      closeHunk();
    } else if (line.startsWith("***") || files.length === 0 || kind === "Delete") {
      continue;
    } else if (kind === "Add") {
      hunk.push(line.startsWith("+") ? line : `+${line}`);
    } else if (/^[ +-]/.test(line)) {
      hunk.push(line);
    } else if (line === "") {
      // An empty context line loses its leading space when an editor trims the patch.
      hunk.push(" ");
    }
  }
  closeHunk();
  return { files, diff: out.length > 0 ? `${out.join("\n")}\n` : "" };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

interface AsPlural {
  name: string;
  args: Record<string, unknown>;
  subject: string;
  diff?: string;
}

/** What a call of another agent did, as Plural's own tool, or null when it is one already. */
function asPlural(call: Call): AsPlural | null {
  const { name, args } = call;
  const input = text(args["input"]) || text(args["code"]);
  if ((name === "exec" || name === "js") && /\btools\.\w+\s*\(/.test(input)) {
    const inner = new Set([...input.matchAll(INNER)].map((match) => match[1]!));
    // An edit outranks the commands of the same script: one row shows one thing, and a change to
    // the code is what a reader needs to see.
    const patches = unescape(input).match(PATCH);
    if (patches) return asPlural({ name: "apply_patch", args: { input: patches.join("\n") } });
    const commands = inner.has("exec_command") ? jsValues(input, ["cmd", "command"]) : [];
    if (commands.length > 0) return { name: "bash", args: { command: commands.join("\n") }, subject: commands[0]! };
    if ([...inner].every((tool) => CODE_NOISE.has(tool))) return { name: "write_stdin", args: {}, subject: "" };
    const pages = inner.has("web__run") ? jsValues(input, ["ref_id"]) : [];
    if (pages.length > 0) return { name: "web_fetch", args: { url: pages.join("; ") }, subject: pages.join("; ") };
    const queries = jsValues(input, ["q", "query"]);
    if (queries.length > 0 && (inner.has("web__run") || inner.has("web_search"))) return { name: "web_search", args: { query: queries.join("; ") }, subject: queries.join("; ") };
    const paths = inner.has("view_image") ? jsValues(input, ["path"]) : [];
    if (paths.length > 0) return { name: "read", args: { path: paths[0] }, subject: paths[0]! };
    return { name: "run", args: { code: input }, subject: input.split("\n")[0] ?? "" };
  }
  if (name === "apply_patch" && input) {
    const { files, diff } = patchDiff(input);
    return { name: "edit", args: { path: files.join(", "), patch: input }, subject: files.join(", "), diff };
  }
  if (name === "Task" || name === "Agent" || name === "spawn_agent") {
    const task = text(args["description"]) || text(args["task_name"]) || text(args["prompt"]);
    return { name: "agent", args: { task, agent: text(args["subagent_type"]) || text(args["agent_type"]) || "sub-agent" }, subject: task };
  }
  const same = SAME_AS[name];
  if (same === undefined) return null;
  const path = text(args["path"]) || text(args["file_path"]) || text(args["notebook_path"]);
  const kept: Record<string, unknown> =
    same === "bash"
      ? { command: text(args["command"]) || text(args["cmd"]) }
      : same === "web_fetch"
        ? { url: text(args["url"]) }
        : same === "web_search"
          ? { query: text(args["query"]) }
          : same === "grep" || same === "glob"
            ? { pattern: text(args["pattern"]), path: path || "." }
            : { ...args, path };
  const first = Object.values(kept).find((value): value is string => typeof value === "string" && value !== "");
  return { name: same, args: kept, subject: call.subject || first || "" };
}

interface ToolLike {
  call: { name: string; args: Record<string, unknown>; subject: string };
  diff: string | null;
}

const asPluralCache = new WeakMap<object, object>();

/** A tool item of the feed as Plural's own tool reads it: the same item when it is one already,
 * and one object per item, so rows that compare items keep their memo. */
export function asPluralTool<T extends ToolLike>(item: T): T {
  const known = asPluralCache.get(item);
  if (known !== undefined) return known as T;
  const mapped = asPlural(item.call);
  const shown = mapped === null ? item : { ...item, call: { ...item.call, name: mapped.name, args: mapped.args, subject: mapped.subject }, diff: item.diff ?? mapped.diff ?? null };
  asPluralCache.set(item, shown);
  return shown;
}

// -- one line for a finished block of work -------------------------------------------------------

// Each kind's phrase gives its words' forms for the count, as "{count:file|files}".
const KINDS: { names: string[]; phrase: string }[] = [
  { names: ["read"], phrase: "read {count} {count:file|files}" },
  { names: ["grep", "glob", "ls", "web_search"], phrase: "searched {count} {count:time|times}" },
  { names: ["web_fetch"], phrase: "fetched {count} {count:page|pages}" },
  { names: ["edit", "write"], phrase: "changed {count} {count:file|files}" },
  { names: ["bash", "shell", "run"], phrase: "ran {count} {count:command|commands}" },
];

const EDITS = new Set(["edit", "write"]);

/** The files a block of work changed, by name, once each, in the order it changed them. */
export function changedFiles(steps: Step[]): string[] {
  const files: string[] = [];
  for (const step of steps) {
    if (!EDITS.has(step.call.name)) continue;
    const named = text(step.call.args["path"]) || step.call.subject || "";
    for (const path of named.split(", ")) {
      const name = path.split("/").pop() ?? "";
      if (name && !files.includes(name)) files.push(name);
    }
  }
  return files;
}

/** A finished block of work in one line: "Read 2 files, ran 3 commands", the rest as "other".
 * With `besidesEdits`, the files it changed are left out, for a line that names them itself. */
export function summary(steps: Step[], { besidesEdits = false }: { besidesEdits?: boolean } = {}): string {
  const counts = KINDS.map(() => 0);
  let other = 0;
  for (const step of steps) {
    const kind = KINDS.findIndex((entry) => entry.names.includes(step.call.name));
    if (kind === -1) other += 1;
    else counts[kind]! += 1;
  }
  const parts = KINDS.flatMap((entry, index) => {
    const count = counts[index]!;
    if (count === 0 || (besidesEdits && entry.names.includes("edit"))) return [];
    return [t(entry.phrase, { count })];
  });
  if (other > 0) parts.push(t("{count} other {count:call|calls}", { count: other }));
  const line = parts.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

// -- the note an imported session starts with ----------------------------------------------------

// What an imported session's first prompt starts with, so the model knows where it came from:
// "[Continued from Codex; a copy as of 2026-12-09T14:20+00:00; its first 3 exchanges were left out]".
// Sessions imported before the date was written have only the agent, and the count if any.
const IMPORTED = /^\[Continued from ([^\];]+)((?:; [^\];]*)*)\]\s*/;

export interface Imported {
  agent: string;
  /** When the copy of the other agent's session was taken, or null when the note does not say. */
  copiedAt: string | null;
  /** How many of its first exchanges did not come over. */
  leftOut: number;
  text: string;
}

/** Where an imported session came from and the prompt without that note, or null. */
export function importedFrom(prompt: string): Imported | null {
  const match = IMPORTED.exec(prompt);
  if (!match) return null;
  const parts = match[2]!.split("; ").slice(1);
  const copiedAt = parts.map((part) => /^a copy as of (.+)$/.exec(part)?.[1]).find((found) => found !== undefined) ?? null;
  const leftOut = parts.map((part) => /^its first (\d+) exchanges were left out$/.exec(part)?.[1]).find((found) => found !== undefined);
  return { agent: match[1]!, copiedAt, leftOut: leftOut === undefined ? 0 : Number(leftOut), text: prompt.slice(match[0].length) };
}
