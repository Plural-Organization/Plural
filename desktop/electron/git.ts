// Git in a hosted session's folder, for the Changes panel. Every command runs through execFile
// with an argument list (never a shell string), in the folder, and every path it touches is
// checked to stay inside that folder. Nothing here pushes, resets hard or cleans.
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { isAbsolute, relative, resolve, sep, join } from "node:path";

/** Git's empty tree: what a repository without commits is compared against. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_DIFF = 2_000_000;

export type ChangeGroup = "modified" | "added" | "deleted" | "untracked";

export interface ChangedFile {
  path: string;
  /** The old path of a rename. */
  from: string | null;
  group: ChangeGroup;
  staged: boolean;
  unstaged: boolean;
  added: number;
  removed: number;
  binary: boolean;
}

export type GitStatus =
  | { repo: false }
  | { repo: true; branch: string | null; upstream: string | null; ahead: number; behind: number; hasHead: boolean; files: ChangedFile[] };

interface Run {
  code: number;
  out: string;
  err: string;
}

function git(cwd: string, args: string[], input?: string): Promise<Run> {
  return new Promise((done) => {
    const child = execFile("git", ["-c", "core.quotepath=off", "-c", "color.ui=false", ...args], { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1) : 0;
      done({ code, out: String(stdout), err: String(stderr) });
    });
    if (input !== undefined) child.stdin?.end(input);
  });
}

function failed(run: Run, fallback: string): Error {
  return new Error((run.err.trim() || run.out.trim()).split("\n").filter(Boolean).at(-1) ?? fallback);
}

/** The path relative to the folder, refused when it would leave the folder. */
function inside(folder: string, path: string): string {
  if (typeof path !== "string" || path === "" || path.includes("\0") || isAbsolute(path)) throw new Error("that path is not in the project folder");
  const root = realpathSync(folder);
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("..")) throw new Error("that path is not in the project folder");
  // The text of the path is not enough: a folder on the way may be a link to somewhere else
  // (the agent can make one), so every folder on the way must be a real folder inside the root.
  const parts = rel.split(sep);
  let at = root;
  for (const part of parts.slice(0, -1)) {
    at = join(at, part);
    let stat;
    try {
      stat = lstatSync(at);
    } catch {
      break; // Not on disk (a deleted file's folder): nothing to follow.
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("that path goes through a link out of the project folder");
  }
  return rel;
}

async function hasHead(folder: string): Promise<boolean> {
  return (await git(folder, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
}

function countLines(folder: string, rel: string): { added: number; binary: boolean } {
  try {
    const full = resolve(folder, rel);
    const stat = lstatSync(full);
    if (!stat.isFile() || stat.size > 4_000_000) return { added: 0, binary: !stat.isFile() ? false : true };
    const data = readFileSync(full);
    if (data.subarray(0, 8000).includes(0)) return { added: 0, binary: true };
    const text = data.toString("utf8");
    if (text === "") return { added: 0, binary: false };
    return { added: text.split("\n").length - (text.endsWith("\n") ? 1 : 0), binary: false };
  } catch {
    return { added: 0, binary: false };
  }
}

export async function status(folder: string): Promise<GitStatus> {
  const top = await git(folder, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) return { repo: false };
  const head = await hasHead(folder);
  // Git names paths from the repository's top; the panel names them from the session folder.
  const prefix = (await git(folder, ["rev-parse", "--show-prefix"])).out.trim();
  const local = (path: string) => (prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path);
  const run = await git(folder, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--", "."]);
  if (run.code !== 0) throw failed(run, "git status failed");
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const files: ChangedFile[] = [];
  const fields = run.out.split("\0");
  for (let index = 0; index < fields.length; index++) {
    const entry = fields[index]!;
    if (entry === "") continue;
    if (entry.startsWith("# branch.head ")) {
      const name = entry.slice(14);
      branch = name === "(detached)" ? null : name;
    } else if (entry.startsWith("# branch.upstream ")) {
      upstream = entry.slice(18);
    } else if (entry.startsWith("# branch.ab ")) {
      const match = entry.match(/\+(\d+) -(\d+)/);
      ahead = Number(match?.[1] ?? 0);
      behind = Number(match?.[2] ?? 0);
    } else if (entry.startsWith("1 ") || entry.startsWith("2 ")) {
      const parts = entry.split(" ");
      const xy = parts[1]!;
      const renamed = entry.startsWith("2 ");
      const path = local(parts.slice(renamed ? 9 : 8).join(" "));
      const from = renamed ? local(fields[++index] ?? "") : null;
      const x = xy[0]!;
      const y = xy[1]!;
      const group: ChangeGroup = x === "D" || y === "D" ? "deleted" : x === "A" || renamed ? "added" : "modified";
      files.push({ path, from, group, staged: x !== ".", unstaged: y !== ".", added: 0, removed: 0, binary: false });
    } else if (entry.startsWith("u ")) {
      const parts = entry.split(" ");
      files.push({ path: local(parts.slice(10).join(" ")), from: null, group: "modified", staged: false, unstaged: true, added: 0, removed: 0, binary: false });
    } else if (entry.startsWith("? ")) {
      const path = local(entry.slice(2));
      files.push({ path, from: null, group: "untracked", staged: false, unstaged: true, ...countLines(folder, path), removed: 0 });
    }
  }
  // Line counts against the last commit, staged and unstaged together.
  const numstat = await git(folder, ["diff", head ? "HEAD" : EMPTY_TREE, "--numstat", "-z", "-M", "--", "."]);
  if (numstat.code === 0) {
    const byPath = new Map(files.map((file) => [file.path, file]));
    const parts = numstat.out.split("\0");
    for (let index = 0; index < parts.length; index++) {
      const line = parts[index]!;
      const match = line.match(/^(-|\d+)\t(-|\d+)\t(.*)$/);
      if (!match) continue;
      let path = match[3]!;
      // A rename: "a\tb\t" then the old and the new path as their own fields.
      if (path === "") {
        index++;
        path = parts[++index] ?? "";
      }
      const file = byPath.get(local(path));
      if (!file) continue;
      file.binary = match[1] === "-";
      file.added = file.binary ? 0 : Number(match[1]);
      file.removed = file.binary ? 0 : Number(match[2]);
    }
  }
  const order: Record<ChangeGroup, number> = { modified: 0, added: 1, deleted: 2, untracked: 3 };
  files.sort((a, b) => order[a.group] - order[b.group] || a.path.localeCompare(b.path));
  return { repo: true, branch, upstream, ahead, behind, hasHead: head, files };
}

/** The file's change as a unified diff: against the last commit, or all added when untracked. */
export async function diff(folder: string, path: string): Promise<string> {
  const rel = inside(folder, path);
  const tracked = (await git(folder, ["ls-files", "--error-unmatch", "--", rel])).code === 0 || (await hasHead(folder) && (await git(folder, ["cat-file", "-e", `HEAD:${rel}`])).code === 0);
  let run: Run;
  if (tracked) {
    run = await git(folder, ["diff", (await hasHead(folder)) ? "HEAD" : EMPTY_TREE, "--no-ext-diff", "-M", "--", rel]);
  } else {
    // `--no-index` answers 1 when the files differ, which they always do here.
    run = await git(folder, ["diff", "--no-index", "--no-ext-diff", "--", "/dev/null", rel]);
    if (run.code === 1) run = { ...run, code: 0 };
  }
  if (run.code !== 0) throw failed(run, "git diff failed");
  return run.out.length > MAX_DIFF ? run.out.slice(0, MAX_DIFF) : run.out;
}

/** Puts one file back the way the last commit has it; an untracked file is deleted. */
export async function discardFile(folder: string, path: string): Promise<void> {
  const rel = inside(folder, path);
  const head = await hasHead(folder);
  const inHead = head && (await git(folder, ["cat-file", "-e", `HEAD:${rel}`])).code === 0;
  if (inHead) {
    const run = await git(folder, ["checkout", "HEAD", "--", rel]);
    if (run.code !== 0) throw failed(run, "could not discard the file");
    return;
  }
  // Not in the last commit: drop it from the index if it is there, then delete the file.
  if ((await git(folder, ["ls-files", "--error-unmatch", "--", rel])).code === 0) {
    const run = await git(folder, ["rm", "--cached", "--quiet", "-f", "--", rel]);
    if (run.code !== 0) throw failed(run, "could not discard the file");
  }
  const full = resolve(realpathSync(folder), rel);
  if (existsSync(full) && lstatSync(full).isFile()) unlinkSync(full);
  else if (existsSync(full)) throw new Error("only files can be discarded here");
}

/** Reverses one hunk in the working tree. The hunk must still be in the file's current diff. */
export async function discardHunk(folder: string, path: string, hunk: string): Promise<void> {
  const rel = inside(folder, path);
  const current = await diff(folder, rel);
  const at = current.search(/^@@ /m);
  if (at < 0 || typeof hunk !== "string" || !hunk.startsWith("@@ ")) throw new Error("that change is no longer there; refresh and try again");
  const header = current.slice(0, at);
  const body = hunk.endsWith("\n") ? hunk : `${hunk}\n`;
  if (!current.includes(body)) throw new Error("that change is no longer there; refresh and try again");
  if (/^new file mode/m.test(header)) throw new Error("discard the whole file instead");
  const run = await git(folder, ["apply", "-R", "--whitespace=nowarn", "-"], header + body);
  if (run.code !== 0) throw failed(run, "could not discard that change");
}

export async function stage(folder: string, paths: string[]): Promise<void> {
  const rels = paths.map((path) => inside(folder, path));
  if (rels.length === 0) return;
  const run = await git(folder, ["add", "-A", "--", ...rels]);
  if (run.code !== 0) throw failed(run, "could not stage");
}

export async function unstage(folder: string, paths: string[]): Promise<void> {
  const rels = paths.map((path) => inside(folder, path));
  if (rels.length === 0) return;
  const run = (await hasHead(folder)) ? await git(folder, ["restore", "--staged", "--", ...rels]) : await git(folder, ["rm", "--cached", "--quiet", "-r", "--", ...rels]);
  if (run.code !== 0) throw failed(run, "could not unstage");
}

/** Commits what is staged, or every change in the folder when `all` is set. */
export async function commit(folder: string, message: string, all: boolean): Promise<string> {
  const text = String(message).trim();
  if (text === "") throw new Error("write a commit message first");
  if (all) {
    const add = await git(folder, ["add", "-A", "--", "."]);
    if (add.code !== 0) throw failed(add, "could not stage the changes");
  }
  const run = await git(folder, ["commit", "-F", "-"], `${text}\n`);
  if (run.code !== 0) throw failed(run, "the commit failed");
  const sha = await git(folder, ["rev-parse", "--short", "HEAD"]);
  return sha.out.trim();
}
