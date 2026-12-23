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
