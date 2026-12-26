// Files of a session's folder being changed beside the chat, and not saved yet. Kept outside the pane, so
// closing it or looking at another document loses nothing, and in the page's storage, so that neither does a
// reload or quitting the app.
import { DaemonError, type SessionFile } from "@plural/client";
import { useSyncExternalStore } from "react";
import { daemon } from "~/platform";

export interface FileEdit {
  /** With `\n` between its lines, as a text field has it; `crlf` puts the file's own back. */
  text: string;
  /** What is on disk, as far as this edit knows; null for one from before a reload, which only knows its version. */
  saved: string | null;
  version: string;
  crlf: boolean;
  saving: boolean;
  /** Why the last save failed; `file_changed` when someone else changed the file meanwhile. */
  problem: unknown;
}

const PREFIX = "plural.edit.";
// All that the app stores has some five million characters. Past this many the edits left alone longest are kept
// only for as long as the window lives.
const KEPT_CHARS = 2_000_000;

export const isUnsaved = (edit: FileEdit): boolean => edit.text !== edit.saved;

function kept(): Map<string, FileEdit> {
  const found = new Map<string, FileEdit>();
  try {
    for (let at = 0; at < localStorage.length; at++) {
      const name = localStorage.key(at)!;
      if (!name.startsWith(PREFIX)) continue;
      const { text, version, crlf } = JSON.parse(localStorage.getItem(name)!) as FileEdit;
      found.set(name.slice(PREFIX.length), { text, saved: null, version, crlf, saving: false, problem: null });
    }
  } catch {
    // Blocked, or not what this module wrote: the rest stays closed.
  }
  return found;
}

function keep(key: string, edit: FileEdit | null): void {
  try {
    if (edit === null || !isUnsaved(edit)) return localStorage.removeItem(PREFIX + key);
    let left = KEPT_CHARS;
    for (const [other, { text }] of [...edits].filter(([, item]) => isUnsaved(item)).reverse()) if ((left -= text.length) < 0) localStorage.removeItem(PREFIX + other);
    if (edit.text.length <= KEPT_CHARS) localStorage.setItem(PREFIX + key, JSON.stringify({ text: edit.text, version: edit.version, crlf: edit.crlf }));
  } catch {
    // Full or blocked: the text lasts as long as the window.
  }
}

// The one changed last is the last.
const edits = kept();
const listeners = new Set<() => void>();
const keyOf = (room: string, path: string) => `${room}\n${path}`;

function put(key: string, edit: FileEdit | null): void {
  edits.delete(key);
  if (edit !== null) edits.set(key, edit);
  keep(key, edit);
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const editOf = (room: string, path: string): FileEdit | null => edits.get(keyOf(room, path)) ?? null;

export function useFileEdit(room: string | null, path: string | null): FileEdit | null {
  return useSyncExternalStore(subscribe, () => (room === null || path === null ? null : editOf(room, path)));
}

export const isConflict = (edit: FileEdit): boolean => edit.problem instanceof DaemonError && edit.problem.code === "file_changed";

/**
 * Starts changing a file as it was just read. One with changes not saved yet goes on as it is; one without
 * any takes what is on disk now. False when it cannot come back from a text field whole: shown in part,
 * not UTF-8, or with line ends of both kinds.
 */
export function beginEdit(room: string, file: SessionFile): boolean {
  const key = keyOf(room, file.path);
  const begun = edits.get(key);
  if (begun !== undefined) {
    if (isUnsaved(begun) || begun.saving || begun.version === file.version) return true;
    put(key, null);
  }
  const text = file.text.replaceAll("\r\n", "\n");
  const crlf = text !== file.text;
  if (!file.version || text.includes("\r") || (crlf && text.replaceAll("\n", "\r\n") !== file.text)) return false;
  put(key, { text, saved: text, version: file.version, crlf, saving: false, problem: null });
  return true;
}

export function changeEdit(room: string, path: string, text: string): void {
  const edit = editOf(room, path);
  if (edit !== null) put(keyOf(room, path), { ...edit, text });
}

export const endEdit = (room: string, path: string): void => put(keyOf(room, path), null);

/** The files of a session with changes not saved yet. */
export function unsavedFiles(room: string): { path: string; text: string }[] {
  const start = keyOf(room, "");
  return [...edits].filter(([key, edit]) => key.startsWith(start) && isUnsaved(edit)).map(([key, { text }]) => ({ path: key.slice(start.length), text }));
}

/** The paths of those files, one per line: the same words while they are the same files. */
export function useUnsavedPaths(room: string | null): string {
  return useSyncExternalStore(subscribe, () => (room === null ? "" : unsavedFiles(room).map(({ path }) => path).join("\n")));
}

/** The session is gone, and with it the files these were for. */
export function forgetEdits(room: string): void {
  for (const { path } of unsavedFiles(room)) endEdit(room, path);
}

/** Writes it to disk. `over` also replaces what someone else wrote since the file was opened. */
export async function saveEdit(room: string, path: string, over = false, files: Pick<ReturnType<typeof daemon>, "sessionFile" | "saveSessionFile"> = daemon()): Promise<void> {
  const key = keyOf(room, path);
  const edit = edits.get(key);
  if (edit === undefined || edit.saving) return;
  const { text } = edit;
  put(key, { ...edit, saving: true, problem: null });
  let done: Partial<FileEdit>;
  try {
    const version = over ? ((await files.sessionFile(room, path)).version ?? edit.version) : edit.version;
    const saved = await files.saveSessionFile(room, { path, text: edit.crlf ? text.replaceAll("\n", "\r\n") : text, version });
    done = { saved: text, version: saved.version };
  } catch (problem) {
    done = { problem };
  }
  // What was typed while it was being written stays, unsaved.
  const now = edits.get(key);
  if (now !== undefined) put(key, { ...now, ...done, saving: false });
}
