// The files of a channel (ADR 0062): how a link to one is written, what an agent's calls say of them, and where in a
// text a note belongs.
import type { ChannelFile, ToolCallView } from "@plural/client";
import { t } from "~/i18n";

/** Files in pages and messages point at the hub's attachments by this scheme. */
export const FILE_SCHEME = "plural-attachment:";

/** A link to a file, as pages and messages hold it. Brackets in a name would end the link early. */
export const fileLink = (id: string, name: string): string => `[${name.replace(/[[\]\n]/g, " ").trim() || "file"}](${FILE_SCHEME}${id})`;

export interface NamedFile {
  id: string;
  name: string;
  version: number;
  channelId: string;
  channel: string;
}

// The headings of plural/agent/tools/extra/team_files.py.
const HEADING = /^## (.+?) · file ([A-Za-z0-9_-]+) · v(\d+) · in ([A-Za-z0-9_-]+) #(.+)$/gm;

export const namedFiles = (output: string): NamedFile[] => [...output.matchAll(HEADING)].map((match) => ({ name: match[1]!, id: match[2]!, version: Number(match[3]), channelId: match[4]!, channel: match[5]! }));

export const SEND_FILE = "file_send";
const OPENING = new Set(["file_read", "file_save", SEND_FILE]);

export interface FileEdit {
  old: string;
  new: string;
  everywhere: boolean;
}

export interface AskedFile {
  /** The file of the workspace it sends, or the name of the team's file it edits. */
  path: string;
  /** The changes to a text that has no copy in the workspace; null when the file itself is sent. */
  edits: FileEdit[] | null;
  /** Null for the channel the session is shown in. */
  channel: string | null;
  /** The file it is a new version of. */
  file: string | null;
  answers: number;
}

const words = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

/** Null when one of them is not understood in full. */
function fileEdits(value: unknown): FileEdit[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const edits: FileEdit[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== "object" || item === null) return null;
    const { old, new: next, replace_all: everywhere = false, ...unknown } = item as Record<string, unknown>;
    if (typeof old !== "string" || typeof next !== "string" || typeof everywhere !== "boolean" || Object.keys(unknown).length > 0) return null;
    edits.push({ old, new: next, everywhere });
  }
  return edits;
}

/** What `file_send` asks to send. Null when the arguments are not the ones known here: the call is then shown as it is. */
export function askedFile(call: Pick<ToolCallView, "name" | "args" | "subject">): AskedFile | null {
  if (call.name !== SEND_FILE) return null;
  const { path, channel, file, answers, edits, ...unknown } = call.args;
  const none = edits === undefined || edits === null || (Array.isArray(edits) && edits.length === 0);
  const changes = none ? null : fileEdits(edits);
  const at = none ? words(path) : words(path) === null && changes !== null && words(file) !== null ? call.subject : null;
  if (Object.keys(unknown).length > 0 || at === null) return null;
  return { path: at, edits: changes, channel: words(channel)?.replace(/^#/, "") ?? null, file: words(file)?.replace(FILE_SCHEME, "") ?? null, answers: Array.isArray(answers) ? answers.length : 0 };
}

/** What `file_save` asks to put in the workspace, and where. Null when the arguments are not the ones known here. */
export function savedTo(call: Pick<ToolCallView, "name" | "args">): string | null {
  const { file, path, version, ...unknown } = call.args;
  return call.name === "file_save" && Object.keys(unknown).length === 0 && words(file) !== null ? words(path) : null;
}

export type LinkedPart = string | { id: string; name: string };

/** A text cut at the links to files in it; the rest stays as written. */
export function linkedParts(text: string): LinkedPart[] {
  const parts: LinkedPart[] = [];
  let last = 0;
  for (const match of text.matchAll(/\[([^\]\n]+)\]\(plural-attachment:([A-Za-z0-9_-]+)\)/g)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push({ name: match[1]!, id: match[2]! });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** The version of each file a session opened or sent last, the latest first. */
export function openedFiles(calls: readonly { name: string; output: string }[]): NamedFile[] {
  const last = new Map<string, NamedFile>();
  for (const call of calls) {
    if (!OPENING.has(call.name)) continue;
    const [file] = namedFiles(call.output);
    if (file === undefined) continue;
    last.delete(file.id);
    last.set(file.id, file);
  }
  return [...last.values()].reverse();
}

/** What can be written after "@" about a file: its name, for the agent with the id that opens it. */
export function fileCompletions(value: string, files: readonly { id: string; name: string }[]): { id: string; name: string; insert: string }[] {
  const tail = /(^|\s)@([^\s@]*)$/.exec(value);
  if (tail === null) return [];
  const start = tail.index + (tail[1]?.length ?? 0);
  const query = (tail[2] ?? "").toLowerCase();
  return files.filter((file) => file.name.toLowerCase().includes(query)).map((file) => ({ ...file, insert: `${value.slice(0, start)}${fileLink(file.id, file.name)} ` }));
}

/** The text with no spaces, as they differ between what is written, shown and copied, and where each character was. */
const squeezed = (text: string): { text: string; from: number[] } => {
  let out = "";
  const from: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    if (/\s/.test(text[at]!)) continue;
    out += text[at]!;
    from.push(at);
  }
  return { text: out, from };
};

/** Where `quote` stands in `text`, whatever the spaces and line ends between its words; null when it is gone. */
export function findQuote(text: string, quote: string): [start: number, end: number] | null {
  const all = squeezed(text);
  const wanted = squeezed(quote).text;
  const at = wanted === "" ? -1 : all.text.indexOf(wanted);
  return at < 0 ? null : [all.from[at]!, all.from[at + wanted.length - 1]! + 1];
}

/** The same place in what is on screen. */
export function quoteRange(root: Node, quote: string): Range | null {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const starts: number[] = [];
  let text = "";
  for (const node of nodes) {
    starts.push(text.length);
    text += node.data;
  }
  const found = findQuote(text, quote);
  if (found === null) return null;
  const holding = (offset: number): number => {
    let index = 0;
    while (index + 1 < starts.length && starts[index + 1]! <= offset) index += 1;
    return index;
  };
  const first = holding(found[0]);
  const last = holding(found[1] - 1);
  const range = document.createRange();
  range.setStart(nodes[first]!, found[0] - starts[first]!);
  range.setEnd(nodes[last]!, found[1] - starts[last]!);
  return range;
}

/** What an agent is told when it is given a file to change. The file and the notes it reads itself, as the team's data. */
export function fixPrompt(file: ChannelFile, channel: string, extra: string): string {
  const open = file.open_notes ?? 0;
  return [
    t("Change the team's file {file} from #{channel}.", { file: fileLink(file.id, file.file.name), channel }),
    open > 0
      ? t("Read it with file_read: its open notes are there too. Change what the notes ask for and send the new version with file_send, naming the file and the notes you answered. If it is text, send only the edits: no copy in this folder is needed.")
      : t("Read it with file_read, change it and send the new version with file_send, naming the file. If it is text, send only the edits: no copy in this folder is needed."),
    ...(extra === "" ? [] : [open > 0 ? t("Also: {text}", { text: extra }) : t("What to change: {text}", { text: extra })]),
  ].join("\n\n");
}

/** The ask to look again at a file that has a newer version. */
export const againPrompt = (id: string, name: string, version: number): string => t("Read {file} again: the team has version {number} now.", { file: fileLink(id, name), number: version });
