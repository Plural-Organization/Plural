// Files of a session's folder being changed beside the chat, and not saved yet. Kept outside the pane, so
// closing it or looking at another document loses nothing. In memory only: quitting the app drops them.
import { DaemonError, type SessionFile } from "@plural/client";
import { useSyncExternalStore } from "react";
import { daemon } from "~/platform";

export interface FileEdit {
  /** With `\n` between its lines, as a text field has it; `crlf` puts the file's own back. */
  text: string;
  /** What is on disk, as far as this edit knows. */
  saved: string;
  version: string;
  crlf: boolean;
  saving: boolean;
  /** Why the last save failed; `file_changed` when someone else changed the file meanwhile. */
  problem: unknown;
}

const edits = new Map<string, FileEdit>();
const listeners = new Set<() => void>();
const keyOf = (room: string, path: string) => `${room}\n${path}`;

function put(key: string, edit: FileEdit | null): void {
  if (edit === null) edits.delete(key);
  else edits.set(key, edit);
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

export const isUnsaved = (edit: FileEdit): boolean => edit.text !== edit.saved;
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
