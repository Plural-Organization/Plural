// The Tab and Enter keys of a code editor, for a plain text field.

/** What one step in is in this file: a tab, or the spaces its first indented line starts with. */
export function indentOf(text: string): string {
  const found = /^(\t| {2,8})(?=\S)/m.exec(text)?.[1];
  return found ?? "  ";
}

/** Moves the lines the selection touches a step in, or out: the range to replace and what goes there. */
export function shiftLines(text: string, start: number, end: number, indent: string, out: boolean): { from: number; to: number; insert: string } {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  // A selection that ends at the start of a line does not touch that line.
  const last = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const next = text.indexOf("\n", last);
  const to = next === -1 ? text.length : next;
  const lines = text.slice(from, to).split("\n");
  const step = new RegExp(`^(?:\t| {1,${indent === "\t" ? 4 : indent.length}})`);
  return { from, to, insert: lines.map((line) => (out ? line.replace(step, "") : line === "" ? line : indent + line)).join("\n") };
}

/** The whitespace the line of the caret starts with, for the line after it. */
export function leading(text: string, caret: number): string {
  return /^[\t ]*/.exec(text.slice(text.lastIndexOf("\n", caret - 1) + 1, caret))![0];
}
