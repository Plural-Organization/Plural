import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";

// Folders that hold a person's secrets (the host key, API keys, sessions) belong to that person alone.
// `mkdirSync(path, { recursive: true })` makes them `0755` under the usual umask, and the daemon's
// socket is safe only because its folder is closed to everyone else (ADR 0022). So a folder made here
// is private from the start, and an open one of the person's own is closed the next time it is used.

const OTHERS = 0o077;

/** Takes the group's and others' rights off a folder of the person's own. True when it changed. */
export function closeDir(path: string): boolean {
  try {
    const info = statSync(path);
    // No user ids on Windows, where there is nothing to close.
    if (!info.isDirectory() || typeof process.getuid !== "function" || info.uid !== process.getuid()) return false;
    if ((info.mode & OTHERS) === 0) return false;
    chmodSync(path, (info.mode & 0o7777 & ~OTHERS) | 0o700);
    return true;
  } catch {
    return false;
  }
}

/** Makes `path` and the folders missing above it, each private, and closes `path` if it is open. Never narrows a folder that was there above it. */
export function ensurePrivateDir(path: string): string {
  const missing: string[] = [];
  for (let here = path; !existsSync(here) && dirname(here) !== here; here = dirname(here)) missing.push(here);
  for (const folder of missing.reverse()) {
    try {
      mkdirSync(folder, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  closeDir(path);
  return path;
}
