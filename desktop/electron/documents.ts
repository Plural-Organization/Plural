// A file the chat names that is not text, opened by the host in another program of this computer. Only kinds that
// are looked at and run nothing are opened; anything else (a script, an app, an installer, an archive) is shown in
// its folder, and the person decides.
import { extname, isAbsolute } from "node:path";

const LOOKED_AT = new Set([
  ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".heif", ".bmp", ".tif", ".tiff", ".avif",
  ".mp4", ".mov", ".m4v", ".mkv", ".webm", ".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg",
  ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".rtf", ".epub", ".pages", ".numbers", ".key",
]);

export const isLookedAt = (path: string): boolean => LOOKED_AT.has(extname(path).toLowerCase());

/** Where the file is, from the daemon's answer to reading it: only one it found, may show and could not as text. */
export function binaryPath(reply: { body: unknown }): string | null {
  const { code, path } = (reply.body as { error?: { code?: unknown; path?: unknown } } | undefined)?.error ?? {};
  return code === "binary" && typeof path === "string" && isAbsolute(path) ? path : null;
}

/** The file outside the session's folder that the daemon read and named by its whole path; null for any other answer. */
export function outsidePath(reply: { status: number; body: unknown }): string | null {
  const path = (reply.body as { path?: unknown } | undefined)?.path;
  return reply.status === 200 && typeof path === "string" && isAbsolute(path) ? path : null;
}
