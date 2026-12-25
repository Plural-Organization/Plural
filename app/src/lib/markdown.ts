// The same small Markdown reader as Plural's web client: the blocks a message is made of. The chat draws
// them, and the canvas reads them to tell a document from a reply.
export type Block =
  | { kind: "code"; lang: string; text: string; file?: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[]; start?: number }
  | { kind: "table"; headers: string[]; rows: string[][] }
  | { kind: "quote"; text: string }
  | { kind: "paragraph"; text: string };

// Up to three spaces in (a block inside a list), then the info: a language, a file, or both.
const FENCE = /^( {0,3})```([^`]*)$/;
const INFO = /^(\S*)\s*(.*)$/s;
const TITLE = /\b(?:title|file|filename|path)=["']?([^"'\s]+)/;
const HEADING = /^(#{1,4})\s+(.*)$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const TABLE_DIVIDER = /^\s*(?:\|\s*)?:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+(?:\|\s*)?$/;

function tableCells(line: string): string[] {
  const source = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  let escaped = false;
  let code = false;
  for (const character of source) {
    if (escaped) {
      cell += character === "|" ? "|" : `\\${character}`;
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (character === "`") {
      cell += character;
      code = !code;
    } else if (character === "|" && !code) {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += character;
    }
  }
  if (escaped) cell += "\\";
  cells.push(cell.trim());
  return cells;
}

/** "ts", "ts:src/app.ts", "src/app.ts" or 'python title="tool.py"': the language and, when named, the file. */
export function fenceInfo(first: string, rest: string): { lang: string; file?: string } {
  const titled = TITLE.exec(rest)?.[1];
  const colon = first.indexOf(":");
  if (colon > 0) return { lang: first.slice(0, colon), file: first.slice(colon + 1) || titled || undefined };
  // No language name holds a dot or a slash; a file's name does.
  if (/[./]/.test(first)) return { lang: first.includes(".") ? first.slice(first.lastIndexOf(".") + 1) : "", file: first };
  if (titled !== undefined) return { lang: first || titled.slice(titled.lastIndexOf(".") + 1), file: titled };
  return { lang: first };
}

export function blocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const fence = FENCE.exec(line);
    if (fence) {
      const indent = fence[1]!.length;
      const [, first, rest] = INFO.exec(fence[2]!.trim())!;
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index]!)) {
        const next = lines[index]!;
        body.push(next.slice(Math.min(indent, next.length - next.trimStart().length)));
        index += 1;
      }
      index += 1;
      out.push({ kind: "code", ...fenceInfo(first!, rest!), text: body.join("\n") });
      continue;
    }
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    if (index + 1 < lines.length && line.includes("|") && TABLE_DIVIDER.test(lines[index + 1]!)) {
      const headers = tableCells(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index]!.includes("|") && lines[index]!.trim() !== "") {
        const cells = tableCells(lines[index]!);
        rows.push(headers.map((_, column) => cells[column] ?? ""));
        index += 1;
      }
      out.push({ kind: "table", headers, rows });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.push({ kind: "heading", level: heading[1]!.length, text: heading[2]! });
      index += 1;
      continue;
    }
    if (BULLET.test(line) || NUMBERED.test(line)) {
      const ordered = NUMBERED.test(line);
      const items: string[] = [];
      while (index < lines.length) {
        const match = (ordered ? NUMBERED : BULLET).exec(lines[index]!);
        if (match) {
          items.push(match[1]!);
        } else if (/^\s{2,}\S/.test(lines[index]!) && !FENCE.test(lines[index]!) && items.length > 0) {
          items[items.length - 1] += ` ${lines[index]!.trim()}`;
        } else {
          break;
        }
        index += 1;
      }
      // A list that goes on after a code block in it keeps counting from where it was.
      const start = ordered ? Number(/^\s*(\d+)/.exec(line)![1]) : 1;
      out.push({ kind: "list", ordered, items, ...(start > 1 ? { start } : {}) });
      continue;
    }
    if (line.startsWith(">")) {
      const body: string[] = [];
      while (index < lines.length && lines[index]!.startsWith(">")) {
        body.push(lines[index]!.replace(/^>\s?/, ""));
        index += 1;
      }
      out.push({ kind: "quote", text: body.join(" ") });
      continue;
    }
    const body: string[] = [];
    while (
      index < lines.length &&
      lines[index]!.trim() !== "" &&
      !FENCE.test(lines[index]!) &&
      !HEADING.test(lines[index]!) &&
      !BULLET.test(lines[index]!) &&
      !NUMBERED.test(lines[index]!)
    ) {
      body.push(lines[index]!);
      index += 1;
    }
    out.push({ kind: "paragraph", text: body.join("\n") });
  }
  return out;
}

/** Whether two blocks say the same, so one already drawn can stay as it is. */
export function sameBlock(a: Block, b: Block): boolean {
  if (a === b) return true;
  if (a.kind === "list" && b.kind === "list") return a.ordered === b.ordered && a.start === b.start && sameTexts(a.items, b.items);
  if (a.kind === "table" && b.kind === "table") return sameTexts(a.headers, b.headers) && a.rows.length === b.rows.length && a.rows.every((row, index) => sameTexts(row, b.rows[index]!));
  if (a.kind === "code" && b.kind === "code") return a.text === b.text && a.lang === b.lang && a.file === b.file;
  if (a.kind === "heading" && b.kind === "heading") return a.text === b.text && a.level === b.level;
  return (a.kind === "quote" || a.kind === "paragraph") && a.kind === b.kind && a.text === (b as { text: string }).text;
}

function sameTexts(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((text, index) => text === b[index]);
}

// A line that is only the start of something: a heading's or a list's mark, a box, a fence with its language, bold not yet begun.
const MARK_ONLY = /^\s*(?:#{1,4}|[-*]|\d+[.)]?|>|\*{1,3}|_{1,2}|[-*]\s+\[[ xX]?\]?|`{1,2}|```[^`]*)\s*$/;
const DIVIDER_BEGUN = /^[\s|:-]*$/;

/**
 * A text still being written, without the marks that are not finished yet: `**bol` shows as bold from
 * its first letter, and a table's first line waits until it is known to be a table. Without this the
 * marks show as typed for a moment, then the words jump into place as they close.
 */
export function whileWriting(source: string): string {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const last = lines.pop()!;
  let fenced = false;
  for (const line of lines) fenced = fenced ? !/^\s*```\s*$/.test(line) : FENCE.test(line);
  if (fenced) return /^\s*`{1,2}$/.test(last) ? lines.join("\n") : source;
  if (MARK_ONLY.test(last)) return lines.join("\n");
  // The table's head, and the line of dashes under it that makes it one.
  const above = lines.at(-1) ?? "";
  if (last.trimStart().startsWith("|")) {
    if (!above.includes("|")) return lines.join("\n");
    if (DIVIDER_BEGUN.test(last) && !TABLE_DIVIDER.test(last) && !(lines.at(-2) ?? "").includes("|")) return lines.slice(0, -1).join("\n");
  } else if (last === "" && above.trimStart().startsWith("|") && !(lines.at(-2) ?? "").includes("|")) return lines.slice(0, -1).join("\n");
  return [...lines, closeMarks(last)].join("\n");
}

/** Where the reveal goes on from `end`: past a link's address and a table's line of dashes once they are here
 * whole. Neither shows, so writing them out letter by letter looks like the reply stopped. */
export function pastHidden(text: string, end: number): number {
  const start = text.lastIndexOf("\n", end - 1) + 1;
  if (/\]\([^)\s]*$/.test(text.slice(start, end))) return end + (/^[^)\s]*\)/.exec(text.slice(end))?.[0].length ?? 0);
  const close = text.indexOf("\n", end);
  if (close === -1 || !text.slice(start, close).trimStart().startsWith("|")) return end;
  if (TABLE_DIVIDER.test(text.slice(start, close))) return close + 1;
  const next = text.indexOf("\n", close + 1);
  return next !== -1 && TABLE_DIVIDER.test(text.slice(close + 1, next)) ? next + 1 : end;
}

function closeMarks(line: string): string {
  let text = line;
  let close = "";
  if ((text.match(/`/g)?.length ?? 0) % 2 === 1) {
    if (text.endsWith("`")) text = text.slice(0, -1);
    else close = "`";
  }
  // Stars and brackets inside code are its own.
  const bare = `${text}${close}`.replace(/`[^`]*`/g, (code) => "\u0000".repeat(code.length)).slice(0, text.length);
  if (close === "") {
    const link = /\[([^[\]]+)(?:\](?:\([^)\s]*)?)?$/.exec(bare);
    // Its words show as they come, the address does not; a task's own box is not a link.
    if (link !== null && !/^\s*[-*]\s+\[[ xX]\]?$/.test(bare)) return closeMarks(text.slice(0, link.index) + text.slice(link.index + 1, link.index + 1 + link[1]!.length));
  }
  if (bare.split("**").length % 2 === 0) {
    if (close === "" && text.endsWith("**")) text = text.slice(0, -2);
    // The first of the two closing stars.
    else if (close === "" && text.endsWith("*")) text += "*";
    else close += "**";
  } else if (close === "" && /(?:^|[\s(])\*$/.test(bare)) text = text.slice(0, -1);
  else if (/(?:^|[\s(])\*[^*\s][^*]*$/.test(bare)) close += "*";
  // Bold does not close after a space, so the space waits for its next word.
  return close === "" ? text : `${text.trimEnd()}${close}`;
}
