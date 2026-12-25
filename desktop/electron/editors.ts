// The code editors installed on this computer, and opening a session's folder or one of its files in
// one of them. The page only ever names an editor by its id from this list and a path: what gets run
// is decided here, with no shell in between.
import { execFile } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";

interface Editor {
  id: string;
  name: string;
  /** The app bundle's name on a Mac. */
  app: string;
  /** The URL scheme that opens a file at a line (`<scheme>://file/<path>:<line>`), where the editor has one. */
  scheme?: string;
}

const EDITORS: readonly Editor[] = [
  { id: "cursor", name: "Cursor", app: "Cursor.app", scheme: "cursor" },
  { id: "vscode", name: "VS Code", app: "Visual Studio Code.app", scheme: "vscode" },
  { id: "windsurf", name: "Windsurf", app: "Windsurf.app", scheme: "windsurf" },
  { id: "zed", name: "Zed", app: "Zed.app", scheme: "zed" },
  { id: "xcode", name: "Xcode", app: "Xcode.app" },
  { id: "idea", name: "IntelliJ IDEA", app: "IntelliJ IDEA.app" },
  { id: "pycharm", name: "PyCharm", app: "PyCharm.app" },
  { id: "webstorm", name: "WebStorm", app: "WebStorm.app" },
  { id: "goland", name: "GoLand", app: "GoLand.app" },
  { id: "sublime", name: "Sublime Text", app: "Sublime Text.app" },
];

function bundle(editor: Editor): string | null {
  for (const root of ["/Applications", join(homedir(), "Applications")]) {
    const path = join(root, editor.app);
    if (existsSync(path)) return path;
  }
  return null;
}

/** The editors found on this computer, in the order they are offered. Only a Mac is looked at so far. */
export function installedEditors(): { id: string; name: string; path: string }[] {
  if (process.platform !== "darwin") return [];
  return EDITORS.flatMap((editor) => {
    const path = bundle(editor);
    return path === null ? [] : [{ id: editor.id, name: editor.name, path }];
  });
}

/** The folder as it really is on disk, or null when it is not an existing folder. */
function realFolder(folder: unknown): string | null {
  if (typeof folder !== "string" || folder === "" || !isAbsolute(folder)) return null;
  try {
    const real = realpathSync(folder);
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/** A file of the folder, by a path relative to it or an absolute one inside it; null for anything else. */
function fileInside(folder: string, file: unknown): string | null {
  if (typeof file !== "string" || file === "" || file.includes("\0")) return null;
  try {
    const real = realpathSync(resolve(folder, file));
    return real.startsWith(folder + sep) && statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function launch(args: string[]): Promise<string> {
  return new Promise((done) => {
    execFile("/usr/bin/open", args, { timeout: 15_000 }, (error) => done(error ? "the editor did not open" : ""));
  });
}

/**
 * Opens `folder` in the editor, or `file` of that folder (at `line` where the editor can go to one). With no
 * folder, `file` is one elsewhere that the daemon read for the host, and opens alone.
 * Answers "" when it opened, else why not, in words for the person.
 */
export async function openInEditor(id: unknown, folder: unknown, file: unknown = null, line: unknown = null): Promise<string> {
  if (process.platform !== "darwin") return "opening an editor is not available on this system yet";
  const editor = EDITORS.find((item) => item.id === id);
  const app = editor === undefined ? null : bundle(editor);
  if (editor === undefined || app === null) return "that editor is not installed";
  const root = folder === null ? null : realFolder(folder);
  if (root === null && folder !== null) return "not a folder";
  if (root !== null && (file === null || file === undefined)) return launch(["-a", app, root]);
  const path = root === null ? (typeof file === "string" && isAbsolute(file) ? file : null) : fileInside(root, file);
  if (path === null) return "the folder has no such file";
  const at = typeof line === "number" && Number.isInteger(line) && line > 0 ? line : null;
  // The folder first, so the file opens in its project and not in a window of its own.
  const opened = root === null ? "" : await launch(["-a", app, root]);
  if (opened !== "") return opened;
  if (editor.scheme !== undefined && at !== null) {
    const url = `${editor.scheme}://file${path.split(sep).map(encodeURIComponent).join("/")}:${at}`;
    return launch(["-a", app, url]);
  }
  return launch(["-a", app, path]);
}
