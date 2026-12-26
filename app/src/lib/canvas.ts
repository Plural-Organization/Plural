// What a session's feed puts in the canvas: documents, long code, files, edits and the sites built from them.
import type { FeedItem } from "@plural/client";
import { blocks } from "./markdown";
import { normalize, siteEntries, siteFiles, type Site } from "./site";

// A code block this long opens in the canvas instead of the feed, and so does a reply that reads as a
// document: long and in sections. An answer, even a titled one of a few paragraphs, stays in the chat.
export const CODE_LINES = 12;
export const DOCUMENT_CHARS = 4000;

const BOLD_LINE = /^\*\*([^*\n]+)\*\*$/;

// The title a reply opens with: a heading, or a line that is bold on its own.
function leadingTitle(text: string): string | null {
  const first = blocks(text)[0];
  if (first?.kind === "heading") {
    return first.text;
  }
  const line = first?.kind === "paragraph" ? first.text.split("\n")[0]!.trim() : "";
  return BOLD_LINE.exec(line)?.[1]?.trim() ?? null;
}

export interface CanvasDoc {
  id: string;
  title: string;
  // A site is the page at `path`, built from the files the agent wrote, and shown live.
  kind: "code" | "text" | "diff" | "site";
  lang: string;
  text: string;
  live: boolean;
  // Opens by itself for everyone when it appears; a diff waits for a click, the feed already shows it.
  auto: boolean;
  // Set for a file the agent wrote or edited; the download keeps its name.
  path?: string;
  // For a file opened from a reply: the line it named, shown in view.
  line?: number;
}

type ToolItem = Extract<FeedItem, { kind: "tool" }>;

export function docTitle(text: string): string {
  const heading = blocks(text).find((block) => block.kind === "heading");
  return leadingTitle(text) ?? (heading?.kind === "heading" ? heading.text : "Document");
}

// What a tool call puts in the canvas: the diff of a finished edit, or the file a write fills.
export function toolDoc(item: ToolItem): CanvasDoc | null {
  const path = typeof item.call.args.path === "string" ? item.call.args.path : item.call.subject;
  if (item.status === "ok" && item.diff !== null) {
    return { id: item.id, title: path, kind: "diff", lang: "diff", text: item.diff, live: false, auto: false, path };
  }
  const file = writtenFile(item);
  if (file === null) {
    return null;
  }
  const lang = langOf(file.path);
  return { id: item.id, title: file.path, kind: lang === "md" ? "text" : "code", lang, text: file.content, live: false, auto: false, path: file.path };
}

// A write the agent made, or is about to make, with the file it fills.
export function writtenFile(item: ToolItem): { path: string; content: string } | null {
  const { path, content } = item.call.args;
  return item.call.name === "write" && item.status !== "failed" && typeof path === "string" && typeof content === "string"
    ? { path, content }
    : null;
}

export function isDocument(text: string): boolean {
  return text.length >= DOCUMENT_CHARS && blocks(text).filter((block) => block.kind === "heading").length >= 2;
}

export function lineCount(text: string): number {
  return text === "" ? 0 : text.split("\n").length;
}

const EXTENSIONS: Record<string, string> = {
  ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", py: "py", rs: "rs", go: "go", rb: "rb", sh: "sh", bash: "sh",
  json: "json", yaml: "yaml", yml: "yaml", toml: "toml", html: "html", css: "css", sql: "sql", md: "md", markdown: "md",
};

export function langOf(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ext === path.toLowerCase() ? "" : ext;
}

/** A file opened from this computer's copy of the session's folder; `line` is the one a reply named. */
export function fileDoc(path: string, text: string, line: number | null = null): CanvasDoc {
  const lang = langOf(path);
  return { id: `file:${path}`, title: path, kind: lang === "md" && line === null ? "text" : "code", lang, text, live: false, auto: false, path, ...(line === null ? {} : { line }) };
}

/** A path of this computer and not of the session's folder: the daemon answers with the whole path only for a file outside it. */
export const isWholePath = (path: string): boolean => /^(?:\/|[A-Za-z]:[\\/])/.test(path);

/** The file outside the session's folder a bare name means: a reply says `notes.md` of one the agent opened by its whole path. */
export function openedElsewhere(items: readonly FeedItem[], asked: string): string | null {
  const name = asked.replace(/^\.\//, "");
  if (isWholePath(name) || /^(?:~|\.\.)\//.test(name)) return null;
  const found = [...items].reverse().find((item) => {
    const path = item.kind === "tool" ? (item.call.args.path ?? item.call.args.file_path) : null;
    return typeof path === "string" && (isWholePath(path) || /^(?:~|\.\.)\//.test(path)) && path.endsWith(`/${name}`);
  });
  return found?.kind === "tool" ? String(found.call.args.path ?? found.call.args.file_path) : null;
}

export function fileName(doc: CanvasDoc): string {
  if (doc.path !== undefined) {
    const name = doc.path.split("/").pop() || "file.txt";
    return doc.kind === "diff" ? `${name}.diff` : name;
  }
  if (doc.kind === "text") {
    return `${doc.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").toLowerCase() || "document"}.md`;
  }
  return `snippet.${EXTENSIONS[doc.lang.toLowerCase()] ?? "txt"}`;
}

// What a reply puts in the canvas, kept with it: a feed is read again at each piece of the reply being
// written, and all the replies before it are the same objects as last time.
const readReplies = new WeakMap<FeedItem, CanvasDoc[]>();

function replyDocs(item: Extract<FeedItem, { kind: "assistant" }>): CanvasDoc[] {
  const read = readReplies.get(item);
  if (read !== undefined) {
    return read;
  }
  const docs: CanvasDoc[] = [];
  const parsed = blocks(item.text);
  if (isDocument(item.text)) {
    docs.push({ id: item.id, title: docTitle(item.text), kind: "text", lang: "md", text: item.text, live: item.streaming, auto: true });
  } else {
    let index = 0;
    parsed.forEach((block, position) => {
      if (block.kind !== "code") {
        return;
      }
      if (lineCount(block.text) >= CODE_LINES) {
        docs.push({
          id: `${item.id}:${index}`,
          title: block.lang || "code",
          kind: "code",
          lang: block.lang,
          text: block.text,
          live: item.streaming && position === parsed.length - 1,
          auto: true,
        });
      }
      index += 1;
    });
  }
  readReplies.set(item, docs);
  return docs;
}

// Every client reads the same feed, so every participant gets the same documents in the same order.
export function canvasDocs(items: FeedItem[], site: Site = siteFiles(items)): CanvasDoc[] {
  const docs: CanvasDoc[] = [];
  // A site joins the list after the change that first wrote its page, and opens for everyone then.
  const entries = new Set(siteEntries(site.files));
  const sites = new Set<string>();
  for (const item of items) {
    if (item.kind === "assistant" && item.text !== "") {
      docs.push(...replyDocs(item));
    } else if (item.kind === "tool") {
      const doc = toolDoc(item);
      if (doc !== null) {
        docs.push(doc);
      }
      const path = typeof item.call.args.path === "string" ? normalize(item.call.args.path) : null;
      if (item.status === "ok" && path !== null && entries.has(path) && !sites.has(path)) {
        sites.add(path);
        docs.push({ id: `site:${path}`, title: `preview · ${path}`, kind: "site", lang: "html", text: path, live: false, auto: true, path });
      }
    }
  }
  return docs;
}

// As many documents as have a tab at once; what opens by itself would fill the row otherwise.
export const DOC_TABS = 12;

/** The tabs with one more document in them: a newer writing of a file takes the place of the older one. */
export function withDocTab(tabs: readonly string[], id: string, docs: readonly CanvasDoc[]): string[] {
  if (tabs.includes(id)) return [...tabs];
  const doc = docs.find((item) => item.id === id);
  const same = doc?.path === undefined ? -1 : tabs.findIndex((tab) => docs.some((item) => item.id === tab && item.path === doc.path && item.kind === doc.kind));
  return same === -1 ? [...tabs, id].slice(-DOC_TABS) : tabs.map((tab, index) => (index === same ? id : tab));
}

/** What the tabs say: a file by its name, with its folder where two have the same one. */
export function docLabels(docs: readonly CanvasDoc[]): string[] {
  const short = (doc: CanvasDoc, parts: number) => (doc.path === undefined ? doc.title : doc.path.split("/").slice(-parts).join("/"));
  const names = docs.map((doc) => short(doc, 1));
  return docs.map((doc, index) => (names.some((name, other) => other !== index && name === names[index] && docs[other]!.path !== doc.path) ? short(doc, 2) : names[index]!));
}
