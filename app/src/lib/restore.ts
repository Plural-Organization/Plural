// Putting files back to before a message (ADR 0050): which messages the agent changed files after,
// and how the room's note about it reads.
import type { FeedItem } from "@plural/client";

const WRITES = new Set(["edit", "write", "multi_edit"]);

/** The files the agent changed after a message, each once, in the order it first did. */
export function filesAfter(items: readonly FeedItem[], promptId: string): string[] {
  const files = new Set<string>();
  let after = false;
  for (const item of items) {
    if (item.kind === "user" && item.id === promptId) after = true;
    else if (after && item.kind === "tool" && item.status === "ok" && WRITES.has(item.call.name)) files.add(item.call.subject);
  }
  return [...files];
}

/** The messages with a change after them: the ones that can be gone back to. */
export function promptsBeforeChanges(items: readonly FeedItem[]): string[] {
  const found: string[] = [];
  let waiting: string[] = [];
  for (const item of items) {
    if (item.kind === "user") waiting.push(item.id);
    else if (waiting.length > 0 && item.kind === "tool" && item.status === "ok" && WRITES.has(item.call.name)) {
      found.push(...waiting);
      waiting = [];
    }
  }
  return found;
}

/** The room's note, a file to a line: which were put back, and which stayed. */
export function restoredFiles(text: string): { restored: string[]; left: string[] } {
  const of = (word: string) => text.split("\n").flatMap((line) => (line.startsWith(`${word} `) ? [line.slice(word.length + 1)] : []));
  return { restored: of("restored"), left: of("left") };
}
