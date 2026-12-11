// What a diff view draws, worked out from a unified diff: its lines, the rows of one or two columns with the hidden
// lines between hunks, and the words that changed inside a line.

export interface DiffLine {
  kind: "add" | "del" | "ctx";
  text: string;
  old: number | null;
  new: number | null;
}

/** Where a hunk starts: what git calls the place, and its first line on each side. */
export interface HunkLine {
  kind: "hunk";
  text: string;
  hunk: number;
  old: number;
  new: number;
}

export interface ParsedDiff {
  path: string | null;
  lines: (DiffLine | HunkLine)[];
  added: number;
  removed: number;
  /** Each hunk's own text, header line included, as `git apply` reads it. */
  hunks: string[];
}

/** Whether text is a unified diff (an edit tool's output often is). */
export function looksLikeDiff(text: string): boolean {
  return /^(---|\+\+\+) /m.test(text) && /^@@ -\d+/m.test(text);
}

export function parseDiff(text: string): ParsedDiff {
  const lines: ParsedDiff["lines"] = [];
  let path: string | null = null;
  let oldAt = 0;
  let newAt = 0;
  let added = 0;
  let removed = 0;
  // The raw lines of each hunk, and how many old and new lines its header says are still to come,
  // so a removed line that reads "--- x" stays a removed line.
  const hunks: string[][] = [];
  let oldLeft = 0;
  let newLeft = 0;
  // Blank lines after the last hunk are the text's own, not the file's.
  let loose = 0;
  const raws = text.split("\n");
  if (raws.at(-1) === "") raws.pop();
  for (const raw of raws) {
    const inHunk = oldLeft > 0 || newLeft > 0;
    if (!inHunk && raw.startsWith("+++ ")) {
      path = raw.slice(4).replace(/^b\//, "").trim() || path;
      continue;
    }
    if (!inHunk && raw.startsWith("--- ")) {
      path = path ?? (raw.slice(4).replace(/^a\//, "").trim() || null);
      continue;
    }
    const hunk = raw.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (hunk) {
      oldAt = Number(hunk[1]);
      newAt = Number(hunk[3]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      hunks.push([raw]);
      // A side with no lines is numbered by the line before it.
      if (oldLeft === 0) oldAt++;
      if (newLeft === 0) newAt++;
      lines.push({ kind: "hunk", text: hunk[5]?.trim() ?? "", hunk: hunks.length - 1, old: oldAt, new: newAt });
      continue;
    }
    // "\ No newline at end of file" belongs to the line before it.
    if (raw.startsWith("\\")) {
      if (hunks.length > 0 && (inHunk || hunks.at(-1)!.length > 1)) hunks.at(-1)!.push(raw);
      continue;
    }
    if (hunks.length > 0 && inHunk) hunks.at(-1)!.push(raw);
    if (raw.startsWith("+")) {
      lines.push({ kind: "add", text: raw.slice(1), old: null, new: newAt++ });
      added++;
      newLeft--;
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", text: raw.slice(1), old: oldAt++, new: null });
      removed++;
      oldLeft--;
    } else if (lines.length > 0 && !raw.startsWith("diff ") && !raw.startsWith("index ")) {
      loose = !inHunk && raw.trim() === "" ? loose + 1 : 0;
      lines.push({ kind: "ctx", text: raw.startsWith(" ") ? raw.slice(1) : raw, old: oldAt++, new: newAt++ });
      oldLeft--;
      newLeft--;
    }
  }
  if (lines.at(-1)?.kind === "ctx") lines.splice(lines.length - loose, loose);
  return { path, lines, added, removed, hunks: hunks.map((hunk) => `${hunk.join("\n")}\n`) };
}

/** How much of the hidden lines is shown: from the hunk above downwards, and from the hunk below upwards. */
export interface Opened {
  above: number;
  below: number;
}

/** Stands for the lines hidden before a hunk (or after the last one, where `hunk` is null), and heads that hunk. */
export interface Bar {
  kind: "bar";
  hunk: number | null;
  text: string;
  hidden: number;
  /** Names the place across refreshes: lines of the last commit do not move when the file is edited. */
  at: number;
}

/** One line in a single column; two cells side by side, with null where the other side has no line. */
export interface LineRow {
  kind: "line";
  cells: (DiffLine | null)[];
}

/** Stands above the opening marker of a conflict. */
export interface ConflictRow {
  kind: "conflict";
  index: number;
}

export type Row = Bar | LineRow | ConflictRow;

/** Puts a row above each conflict's first line; `starts` are the numbers of those lines in the file. */
export function withConflicts(rows: Row[], starts: number[]): Row[] {
  if (starts.length === 0) return rows;
  return rows.flatMap((row) => {
    const index = row.kind === "line" ? starts.findIndex((start) => row.cells.some((cell) => cell !== null && cell.kind !== "del" && cell.new === start)) : -1;
    return index < 0 ? [row] : [{ kind: "conflict", index }, row];
  });
}

/** The lines of the file on disk, when they are the ones the diff was made from. */
export function fileLines(diff: ParsedDiff, after: string | null): string[] | null {
  if (after === null) return null;
  const lines = after.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  for (const line of diff.lines) if (line.kind !== "hunk" && line.new !== null && lines[line.new - 1] !== line.text.replace(/\r$/, "")) return null;
  return lines;
}

export function rowsOf(diff: ParsedDiff, file: string[] | null, opened: ReadonlyMap<number, Opened>, split: boolean): Row[] {
  const rows: Row[] = [];
  const context = (from: number, to: number, shift: number) => {
    for (let at = from; at <= to; at++) {
      const line: DiffLine = { kind: "ctx", text: file![at - 1]!, old: at + shift, new: at };
      rows.push({ kind: "line", cells: split ? [line, line] : [line] });
    }
  };
  const gap = (from: number, to: number, shift: number, bar: Omit<Bar, "kind" | "hidden">) => {
    const count = to - from + 1;
    const open = file === null ? undefined : opened.get(bar.at);
    const above = Math.min(open?.above ?? 0, count);
    const below = Math.min(open?.below ?? 0, count - above);
    if (above > 0) context(from, from + above - 1, shift);
    const hidden = count - above - below;
    if (hidden > 0 || bar.hunk !== null) rows.push({ kind: "bar", ...bar, hidden });
    if (below > 0) context(to - below + 1, to, shift);
  };
  let next = 1;
  let shift = 0;
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    if (split) for (let at = 0; at < Math.max(removed.length, added.length); at++) rows.push({ kind: "line", cells: [removed[at] ?? null, added[at] ?? null] });
    else for (const line of [...removed, ...added]) rows.push({ kind: "line", cells: [line] });
    removed = [];
    added = [];
  };
  for (const line of diff.lines) {
    if (line.kind === "hunk") {
      flush();
      gap(next, line.new - 1, line.old - line.new, { hunk: line.hunk, text: line.text, at: line.old });
      next = line.new;
      shift = line.old - line.new;
    } else if (line.kind === "del") {
      if (added.length > 0) flush();
      removed.push(line);
      shift++;
    } else if (line.kind === "add") {
      added.push(line);
      next++;
      shift--;
    } else {
      flush();
      rows.push({ kind: "line", cells: split ? [line, line] : [line] });
      next++;
    }
  }
  flush();
  if (file !== null) gap(next, file.length, shift, { hunk: null, text: "", at: Infinity });
  return rows;
}

/** Each removed line with the added one that took its place, both ways. */
export function pairsOf(diff: ParsedDiff): Map<DiffLine, DiffLine> {
  const pairs = new Map<DiffLine, DiffLine>();
  let removed: DiffLine[] = [];
  let added = 0;
  for (const line of diff.lines) {
    if (line.kind === "del") {
      if (added > 0) removed = [];
      added = 0;
      removed.push(line);
    } else if (line.kind === "add") {
      const other = removed[added++];
      if (other === undefined) continue;
      pairs.set(line, other);
      pairs.set(other, line);
    } else {
      removed = [];
      added = 0;
    }
  }
  return pairs;
}

/** The two sides of a diff as lines with their numbers: whole when the file is known, else only what the hunks show. */
export function sidesOf(diff: ParsedDiff, file: string[] | null): { old: [number, string][]; new: [number, string][] } {
  const before: [number, string][] = [];
  const after: [number, string][] = [];
  const fill = (to: number) => {
    if (file === null) return;
    while (after.length < to) {
      const text = file[after.length]!;
      before.push([before.length + 1, text]);
      after.push([after.length + 1, text]);
    }
  };
  for (const line of diff.lines) {
    if (line.kind === "hunk") fill(line.new - 1);
    else {
      if (line.old !== null) before.push([line.old, line.text]);
      if (line.new !== null) after.push([line.new, line.text]);
    }
  }
  if (file !== null) fill(file.length);
  return { old: before, new: after };
}

/** Parts of a line, as start and end positions. */
export type Range = [number, number];

const WORDS = /[\p{L}\p{N}_]+|\s+|./gu;
/** Lines longer than this in words are compared only by how they start and end. */
const MAX_WORDS = 200;
/** Two lines with less than this in common are different lines, not one that was edited. */
const ALIKE = 0.4;

/** The parts of two lines that differ, or null when they have too little in common to read as one edited line. */
export function changedWords(before: string, after: string): [Range[], Range[]] | null {
  const a = before.match(WORDS) ?? [];
  const b = after.match(WORDS) ?? [];
  const keptA = new Array<boolean>(a.length).fill(false);
  const keptB = new Array<boolean>(b.length).fill(false);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) keptA[start] = keptB[start++] = true;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) keptA[--endA] = keptB[--endB] = true;
  const height = endA - start;
  const width = endB - start;
  if (height > 0 && width > 0 && height <= MAX_WORDS && width <= MAX_WORDS) {
    // The longest common run of words, from the end backwards.
    const best = Array.from({ length: height + 1 }, () => new Uint16Array(width + 1));
    for (let i = height - 1; i >= 0; i--) for (let j = width - 1; j >= 0; j--) best[i]![j] = a[start + i] === b[start + j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
    for (let i = 0, j = 0; i < height && j < width; ) {
      if (a[start + i] === b[start + j]) keptA[start + i++] = keptB[start + j++] = true;
      else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
      else j++;
    }
  }
  const length = (words: string[], kept: boolean[] | null) => words.reduce((sum, word, at) => sum + (word.trim() !== "" && (kept === null || kept[at]) ? word.length : 0), 0);
  if (length(a, keptA) < ALIKE * Math.max(length(a, null), length(b, null))) return null;
  return [ranges(a, keptA), ranges(b, keptB)];
}

function ranges(words: string[], kept: boolean[]): Range[] {
  const found: Range[] = [];
  let at = 0;
  words.forEach((word, index) => {
    // A space kept between two changed words belongs to the change.
    const changed = !kept[index] || (word.trim() === "" && index > 0 && index < words.length - 1 && !kept[index - 1] && !kept[index + 1]);
    const last = found.at(-1);
    if (changed && last !== undefined && last[1] === at) last[1] = at + word.length;
    else if (changed) found.push([at, at + word.length]);
    at += word.length;
  });
  return found;
}

/** A run of characters with one colour. */
export interface Token {
  length: number;
  color: string | null;
}

export interface Piece {
  text: string;
  color: string | null;
  changed: boolean;
}

/** A line cut where its colour changes and where a changed part starts or ends. */
export function piecesOf(text: string, tokens: Token[], changed: Range[]): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  let range = 0;
  const push = (end: number, color: string | null) => {
    while (at < end) {
      while (range < changed.length && changed[range]![1] <= at) range++;
      const here = changed[range];
      const inside = here !== undefined && here[0] <= at;
      const stop = Math.min(end, here === undefined ? end : inside ? here[1] : here[0]);
      pieces.push({ text: text.slice(at, stop), color, changed: inside });
      at = stop;
    }
  };
  for (const token of tokens) push(Math.min(text.length, at + token.length), token.color);
  push(text.length, null);
  return pieces;
}
