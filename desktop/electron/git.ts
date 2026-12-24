// Git in a hosted session's folder, for the Changes panel. Every command runs through execFile
// with an argument list (never a shell string), in the folder, and every path it touches is
// checked to stay inside that folder. The folder may be a repository, hold several, or both: each
// call works in one of them. Nothing here forces a push, resets hard or cleans.
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";

const COUNTED = 200;
import { basename, dirname, isAbsolute, relative, resolve, sep, join } from "node:path";

/** Git's empty tree: what a repository without commits is compared against. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const MAX_DIFF = 2_000_000;
/** Every diff is read the same way, whatever the person's own git settings say, so that hunks of two diffs compare. */
export const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "-U3", "--inter-hunk-context=0"];
/** How far below the session's folder a repository is looked for, and how many are listed. */
const DEPTH = 3;
const MAX_REPOSITORIES = 200;
/** How many repositories are read at a time. */
const READERS = 8;
const NETWORK_TIMEOUT = 120_000;
/** A push runs the repository's own checks first. */
const PUSH_TIMEOUT = 600_000;

export type ChangeGroup = "conflict" | "modified" | "added" | "deleted" | "untracked";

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
  | {
      repo: true;
      branch: string | null;
      upstream: string | null;
      ahead: number;
      behind: number;
      hasHead: boolean;
      files: ChangedFile[];
      /** Whether there is anywhere to push to. */
      remote: boolean;
      operation: Operation | null;
      last: LastCommit | null;
    };

/** What git is in the middle of, stopped by a conflict or by the person. */
export interface Operation {
  kind: "merge" | "rebase" | "cherry-pick" | "revert";
  /** The message git prepared for the commit that ends it. */
  message: string;
}

export interface LastCommit {
  sha: string;
  subject: string;
  at: string;
  /** It has one parent to go back to, and the branch it follows does not have it yet. */
  undo: boolean;
}

/** A place in a file where git left both sides for a person to choose. */
export interface Conflict {
  /** Line numbers in the file, from 1: the opening marker, the one of the common base if there is one, the middle and the closing. */
  start: number;
  base: number | null;
  middle: number;
  end: number;
  /** What the markers call the two sides. */
  ours: string;
  theirs: string;
  text: string;
}

/** How much of a hunk is in the index. */
export type HunkStaged = "none" | "some" | "all";

/** One file's change against the last commit. */
export interface FileDiff {
  text: string;
  /** The diff is longer than is read: `text` ends early, in the middle of its last hunk. */
  cut: boolean;
  /** The file as it is on disk, for the lines around the hunks; null when it is gone, binary or too large. */
  after: string | null;
  /** For each hunk of `text`, in order. */
  staged: HunkStaged[];
  /** For a file with a conflict: which sides still have the file, and the places to choose in. */
  unmerged: { ours: boolean; theirs: boolean; conflicts: Conflict[] } | null;
}

/** How a repository stands at a glance: the kind of change that asks for attention first. */
export type RepositoryState = "conflict" | "modified" | "added" | "deleted" | "clean" | "unreadable";

/** A repository of the session's folder: the folder itself (`path` is "") or one below it. */
export interface Repository {
  path: string;
  name: string;
  branch: string | null;
  changed: number;
  state: RepositoryState;
}

export interface Branch {
  /** The full ref, which is how a branch is named back. */
  ref: string;
  name: string;
  /** Only on a remote so far; switching to it makes the local branch. */
  remote: boolean;
  /** When its last commit was made. */
  at: string;
}

export interface Run {
  code: number;
  out: string;
  err: string;
  /** The output was longer than is read, and ends early. */
  cut: boolean;
}

/** The commands that run the repository's hooks on purpose: a commit's and a push's own checks. */
const HOOKED = new Set(["commit", "push"]);

export function git(cwd: string, args: string[], input?: string, timeout = 30_000, env: NodeJS.ProcessEnv = {}, maxBuffer = 32 * 1024 * 1024): Promise<Run> {
  return new Promise((done) => {
    // A repository's own config may name a program as its file monitor; looking at a repository must not run it.
    // No other command runs a hook, no remote is reached through a command (`ext::`), and a submodule's change is
    // the commit it moved to, not a diff made inside it.
    const hooks = HOOKED.has(args[0] ?? "") ? [] : ["-c", "core.hooksPath=/dev/null"];
    const child = execFile("git", ["-c", "core.quotepath=off", "-c", "color.ui=false", "-c", "core.fsmonitor=false", "-c", "diff.submodule=short", "-c", "protocol.ext.allow=never", "-c", "protocol.file.allow=user", ...hooks, ...args], { cwd, maxBuffer, timeout, windowsHide: true, env: { ...process.env, LANGUAGE: "en", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...env } }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1) : 0;
      const cut = (error as { code?: unknown } | null)?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      done({ code, out: String(stdout), err: String(stderr), cut });
    });
    if (input !== undefined) child.stdin?.end(input);
  });
}

export function failed(run: Run, fallback: string): Error {
  return new Error((run.err.trim() || run.out.trim()).split("\n").filter(Boolean).at(-1) ?? fallback);
}

/** What went wrong with the branch or the remote: git says it first and follows it with advice. */
export function refusal(run: Run, fallback: string): Error {
  if (/would be overwritten by/.test(run.err)) {
    const files = run.err.split("\n").filter((line) => line.startsWith("\t")).map((line) => line.trim());
    const named = files.length > 3 ? `${files.slice(0, 3).join(", ")} and ${files.length - 3} more` : files.join(", ");
    return new Error(`commit or discard your changes first, they would be overwritten: ${named}`);
  }
  const line = run.err.split("\n").find((item) => /^(fatal|error): /.test(item));
  return line === undefined ? failed(run, fallback) : new Error(line.replace(/^(fatal|error): /, ""));
}

/** The path relative to the folder, refused when it would leave the folder. */
export function inside(folder: string, path: string): string {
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

/** A path where git takes a pattern: `[id].tsx` is that file, not `i.tsx` and `d.tsx`. */
export const literal = (rel: string) => `:(literal)${rel}`;

export async function hasHead(folder: string): Promise<boolean> {
  return (await git(folder, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
}

// Read off the main process's thread: a folder full of new or generated files froze the window after each tool call.
async function countLines(folder: string, rel: string): Promise<{ added: number; binary: boolean }> {
  try {
    const full = resolve(folder, rel);
    const stat = await lstat(full);
    if (!stat.isFile() || stat.size > 4_000_000) return { added: 0, binary: !stat.isFile() ? false : true };
    const data = await readFile(full);
    if (data.subarray(0, 8000).includes(0)) return { added: 0, binary: true };
    const text = data.toString("utf8");
    if (text === "") return { added: 0, binary: false };
    return { added: text.split("\n").length - (text.endsWith("\n") ? 1 : 0), binary: false };
  } catch {
    return { added: 0, binary: false };
  }
}

// Newer git has words of its own for a `.git` file that leads nowhere.
const nowhere = (run: Run) => run.code !== 0 && /^(fatal: not a git repository|(fatal|error): gitfile does not point to a valid repository)/m.test(run.err);

/** Whether git found a repository to work in; one it refuses to read says why. */
function found(run: Run): boolean {
  if (run.code === 0) return true;
  if (run.err === "" || nowhere(run)) return false;
  throw refusal(run, "git could not read this repository");
}

async function inRepository(folder: string): Promise<boolean> {
  return found(await git(folder, ["rev-parse", "--show-toplevel"]));
}

function isRepository(folder: string): boolean {
  const stat = lstatSync(join(folder, ".git"), { throwIfNoEntry: false });
  // A worktree and a submodule have a `.git` file; a `.git` folder without a HEAD is not a repository, and git would
  // go on to the one above it.
  return stat !== undefined && (stat.isFile() || (stat.isDirectory() && existsSync(join(folder, ".git", "HEAD"))));
}

/** The repositories below a folder, as paths from it. One found is not searched further: what it holds is its own. */
async function below(folder: string): Promise<string[]> {
  const found: string[] = [];
  let level = [""];
  for (let depth = 0; depth < DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const at of level) {
      const entries = await readdir(join(folder, at), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        // A link is not a directory here, so nothing outside the folder is reached.
        if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const path = at === "" ? entry.name : `${at}/${entry.name}`;
        if (isRepository(join(folder, path))) found.push(path);
        else next.push(path);
      }
    }
    level = next;
  }
  return found.sort((a, b) => a.localeCompare(b)).slice(0, MAX_REPOSITORIES);
}

/** Does the job for every item, a few at a time: each starts git, and there can be many. */
export async function each<T>(items: T[], job: (item: T, at: number) => Promise<void>): Promise<void> {
  let next = 0;
  const reader = async () => {
    for (let at = next++; at < items.length; at = next++) await job(items[at]!, at);
  };
  await Promise.all(Array.from({ length: READERS }, reader));
}

/** The folder's repositories, each with its branch and how much changed in it: its own first, then those below. */
export async function repositories(folder: string): Promise<Repository[]> {
  const paths = await below(folder);
  // One git refuses to read is listed too, as unreadable.
  if (await inRepository(folder).catch(() => true)) paths.unshift("");
  const found: Repository[] = [];
  await each(paths, async (path, at) => {
    const full = join(folder, path);
    const repository = { path, name: path === "" ? basename(folder) : path };
    try {
      await trusted(full);
      const { branch, files, conflict } = await changes(full);
      const has = (...groups: ChangeGroup[]) => files.some((file) => groups.includes(file.group));
      const state = conflict ? "conflict" : has("modified") ? "modified" : has("added", "untracked") ? "added" : has("deleted") ? "deleted" : "clean";
      found[at] = { ...repository, branch, changed: files.length, state };
    } catch {
      // One broken repository does not hide the others; opening it says what is wrong.
      found[at] = { ...repository, branch: null, changed: 0, state: "unreadable" };
    }
  });
  return found;
}

/** The folder of one repository the page named by its path in the session's folder, refused when git would run a program of its config there. */
export async function repositoryFolder(folder: string, path: string): Promise<string> {
  const full = path === "" ? folder : join(realpathSync(folder), inside(folder, path));
  if (path !== "" && (!lstatSync(full, { throwIfNoEntry: false })?.isDirectory() || !isRepository(full))) throw new Error("that is not a repository of the project folder");
  await trusted(full);
  return full;
}

// Repository config the agent can write that makes git run a program, or include a file that could: refused for any use.
// The daemon holds to the same list (src/plural/security/git.py). Keys can hold any character but a line's end, so `.` takes them all.
const RUNS = /^(include|includeif)\.|^filter\.|^merge\..+\.driver$|^diff\.(external|.+\.(command|textconv))$|^core\.(pager|editor)$|^pager\.|^sequence\.editor$|^hook\..+\.command$|^gc\.recentobjectshook$|^lfs\.(.+\.)?standalonetransferagent$|^lfs\.(customtransfer|extension)\./is;
// ...config that runs a program to sign: refused for a commit, and with a remote (a push can be signed)...
const RUNS_SIGN = /^gpg\.(.+\.)?(program|defaultkeycommand)$/is;
// ...and config that runs a program to reach a remote: refused for fetch, pull and push.
const RUNS_REMOTE = /^core\.(sshcommand|askpass|gitproxy|alternaterefscommand)$|^credential\.(.+\.)?helper$|^remote\..+\.(uploadpack|receivepack|vcs)$|^protocol\./is;
// A partial clone fetches the files it lacks as soon as git reads them, so any use of one can reach its remote.
const PARTIAL = /^extensions\.partialclone$|^remote\..+\.(promisor|partialclonefilter)$/is;
// What `git lfs install` writes, word for word: the program is git-lfs itself, not one the config names.
const LFS = new Map([
  ["filter.lfs.clean", "git-lfs clean -- %f"],
  ["filter.lfs.smudge", "git-lfs smudge -- %f"],
  ["filter.lfs.process", "git-lfs filter-process"],
  ["filter.lfs.required", "true"],
]);

export type GitUse = "read" | "commit" | "switch" | "remote";

/** The repository config keys (its own, its worktree's and what they include) that would run a program for this use. */
function riskyConfig(run: Run, use: GitUse): string[] {
  // A list that ends early could leave out the one that matters. What was printed is config, not a reason.
  if (run.code !== 0) throw refusal({ ...run, out: "" }, "git could not read this repository's config");
  const keys = run.out.split("\0").flatMap((setting, at, fields) => {
    // Two fields for each: where it is set, then its key and, on the lines after it, its value.
    if (at % 2 === 0 || (fields[at - 1] !== "local" && fields[at - 1] !== "worktree")) return [];
    const [, key = "", value = ""] = /^([^\n]*)\n?([^]*)$/.exec(setting) ?? [];
    return LFS.get(key.toLowerCase()) === value ? [] : [key];
  });
  const remote = use === "remote" || keys.some((key) => PARTIAL.test(key));
  return [...new Set(keys.filter((key) => RUNS.test(key) || ((use === "commit" || use === "remote") && RUNS_SIGN.test(key)) || (remote && RUNS_REMOTE.test(key))))];
}

/**
 * The same for a repository and every submodule git goes into from it: those checked out, to compare, fetch and push
 * them, and for a switch or a remote also those only kept in the git folder, which another branch may bring back.
 */
async function programs(folder: string, use: GitUse, seen = new Set<string>()): Promise<string[]> {
  const place = realpathSync.native(folder);
  if (seen.has(place)) return [];
  seen.add(place);
  const [config, index] = await Promise.all([
    git(folder, ["config", "--show-scope", "-z", "--list"]),
    // A list of every file: a large project's is longer than what is read of other commands.
    git(folder, ["ls-files", "--stage", "-z", "--", ":/"], undefined, undefined, undefined, 512 * 1024 * 1024),
  ]);
  if (nowhere(index)) return [];
  if (index.code !== 0) throw refusal({ ...index, out: "" }, "git could not read this repository's list of files");
  const risky = riskyConfig(config, use);
  const within = use === "commit" ? "read" : use;
  const paths = new Set([...`\0${index.out}`.matchAll(/\x00160000 \w+ \d\t([^\0]+)/g)].map((entry) => entry[1]!));
  // A name that is not text cannot be opened from here, so what it holds is not known.
  const unknown = [...paths].filter((path) => path.includes("\ufffd"));
  const submodules = [...paths].filter((path) => existsSync(join(folder, path, ".git")));
  await each(submodules, async (path) => {
    risky.push(...(await programs(join(folder, path), within, seen)).map((key) => `${path}: ${key}`));
  });
  if (use === "switch" || use === "remote") {
    const modules = join((await git(folder, ["rev-parse", "--absolute-git-dir"])).out.replace(/\n$/, ""), "modules");
    await each(await gitFolders(modules), async (at) => {
      // Its files may not be there, and git would not start without the folder they belong in.
      const run = await git(at, ["--git-dir=.", "--work-tree=.", "config", "--show-scope", "-z", "--list"]);
      if (!nowhere(run)) risky.push(...riskyConfig(run, within).map((key) => `${relative(modules, at)}: ${key}`));
    });
  }
  return [...new Set([...risky, ...unknown])];
}

/** Every git folder below a folder. A submodule's name may put its own anywhere in there, also inside another's. */
async function gitFolders(at: string): Promise<string[]> {
  if (!existsSync(at)) return [];
  const entries = await readdir(at, { recursive: true, withFileTypes: true });
  // Most disks of a Mac or Windows take no notice of case, so git finds these however they are written.
  const holding = (name: string) => new Set(entries.filter((entry) => entry.name.toLowerCase() === name).map((entry) => entry.parentPath));
  for (const entry of entries) {
    if (entry.isSymbolicLink() && statSync(join(entry.parentPath, entry.name), { throwIfNoEntry: false })?.isDirectory()) throw new Error("this repository keeps a submodule behind a link; use it in a terminal");
  }
  const [objects, common] = [holding("objects"), holding("commondir")];
  return [...holding("head")].filter((folder) => objects.has(folder) || common.has(folder));
}

/**
 * Refuses a repository git would not stay in: one whose git folder is not its own `.git` (a `.git` file can point
 * anywhere), or whose config, or that of a submodule git goes into, makes git run a program. A submodule's git
 * folder in its superproject's `.git/modules`, and a worktree its repository registered (`<common dir>/worktrees/<name>`), are its own.
 */
export async function trusted(folder: string, use: GitUse = "read"): Promise<void> {
  const reading = programs(folder, use);
  // Where the repository is comes first; what went wrong in this one is thrown when it is waited for.
  reading.catch(() => {});
  const paths = await git(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir", "--show-superproject-working-tree"]);
  // Not a repository: git runs nothing of one.
  if (!found(paths)) return;
  const [top = "", dir = "", common = "", parent = ""] = paths.out.split("\n");
  const real = realpathSync.native;
  const root = real(top);
  const here = real(folder);
  if (here !== root && !here.startsWith(root + sep)) throw new Error("this repository's config makes git work in another folder (core.worktree); open it in a terminal");
  const gitDir = real(dir);
  const own = join(root, ".git");
  const isOwn = gitDir === own && lstatSync(own).isDirectory();
  const isSubmodule = parent !== "" && gitDir.startsWith(join(real(parent), ".git", "modules") + sep);
  const isWorktree = dirname(gitDir) === join(real(common), "worktrees") && registered(gitDir) === own;
  if (!isOwn && !isSubmodule && !isWorktree) throw new Error("this repository's .git points to a git folder elsewhere; open it in a terminal");
  const risky = await reading;
  if (risky.length > 0) throw new Error(`this repository's config runs programs (${risky.join(", ")}); use it in a terminal`);
}

/** The `.git` a worktree's entry in its repository says it belongs to; a relative path is from the entry. */
function registered(gitDir: string): string | null {
  try {
    return realpathSync.native(resolve(gitDir, readFileSync(join(gitDir, "gitdir"), "utf8").trim()));
  } catch {
    return null;
  }
}

/** What `git status` says of a folder: the branch and the changed files, without their line counts. */
async function changes(folder: string) {
  // Git names paths from the repository's top; the panel names them from the session folder.
  const prefix = (await git(folder, ["rev-parse", "--show-prefix"])).out.trim();
  const local = (path: string) => (prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path);
  const run = await git(folder, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--", "."]);
  if (run.code !== 0) throw refusal(run, "git status failed");
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let conflict = false;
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
      conflict = true;
      const parts = entry.split(" ");
      files.push({ path: local(parts.slice(10).join(" ")), from: null, group: "conflict", staged: false, unstaged: true, added: 0, removed: 0, binary: false });
    } else if (entry.startsWith("? ")) {
      // All untracked files are listed, so a folder here is a repository of its own, with changes of its own.
      if (entry.endsWith("/")) continue;
      files.push({ path: local(entry.slice(2)), from: null, group: "untracked", staged: false, unstaged: true, added: 0, removed: 0, binary: false });
    }
  }
  return { branch, upstream, ahead, behind, conflict, files, local };
}

export async function status(folder: string): Promise<GitStatus> {
  if (!(await inRepository(folder))) return { repo: false };
  const head = await hasHead(folder);
  const { branch, upstream, ahead, behind, files, local } = await changes(folder);
  // shortcut: past the first COUNTED new files no lines are counted (they show 0); count in batches if that is missed.
  const untracked = files.filter((file) => file.group === "untracked").slice(0, COUNTED);
  const counts = await Promise.all(untracked.map((file) => countLines(folder, file.path)));
  untracked.forEach((file, index) => Object.assign(file, counts[index]));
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
  const order: Record<ChangeGroup, number> = { conflict: -1, modified: 0, added: 1, deleted: 2, untracked: 3 };
  files.sort((a, b) => order[a.group] - order[b.group] || a.path.localeCompare(b.path));
  const [remotes, operation, last] = await Promise.all([git(folder, ["remote"]), operationOf(folder), head ? git(folder, ["log", "-1", "--no-show-signature", "--format=%H%x1f%P%x1f%cI%x1f%s"]) : null]);
  const [sha = "", parents = "", at = "", subject = ""] = last?.out.trim().split("\x1f") ?? [];
  return {
    repo: true,
    branch,
    upstream,
    ahead,
    behind,
    hasHead: head,
    files,
    remote: remotes.out.trim() !== "",
    operation,
    last: sha === "" ? null : { sha, subject, at, undo: operation === null && /^\S+$/.test(parents) && (upstream === null || ahead > 0) },
  };
}

async function operationOf(folder: string): Promise<Operation | null> {
  const run = await git(folder, ["rev-parse", "--absolute-git-dir"]);
  const at = (name: string) => join(run.out.trim(), name);
  const has = (name: string) => existsSync(at(name));
  const kind = has("rebase-merge") || has("rebase-apply") ? "rebase" : has("MERGE_HEAD") ? "merge" : has("CHERRY_PICK_HEAD") ? "cherry-pick" : has("REVERT_HEAD") ? "revert" : null;
  if (kind === null) return null;
  const message = has("MERGE_MSG") ? readFileSync(at("MERGE_MSG"), "utf8") : "";
  return { kind, message: message.split("\n").filter((line) => !line.startsWith("#")).join("\n").trim() };
}

interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  body: string;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$/;

/** A one-file diff as its header and its hunks. */
function hunksOf(text: string): { header: string; hunks: Hunk[] } {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const hunks: Hunk[] = [];
  const header: string[] = [];
  for (let at = 0; at < lines.length; ) {
    const match = lines[at]!.match(HUNK);
    if (match === null) {
      header.push(lines[at++]!);
      continue;
    }
    const hunk = { oldStart: Number(match[1]), oldCount: Number(match[2] ?? 1), newStart: Number(match[3]), newCount: Number(match[4] ?? 1) };
    const from = at++;
    // Counted by the header: a removed line may itself read "@@ " or "--- ".
    for (let old = hunk.oldCount, next = hunk.newCount; at < lines.length && (old > 0 || next > 0 || lines[at]!.startsWith("\\")); at++) {
      const kind = lines[at]![0];
      if (kind === "\\") continue;
      if (kind !== "+") old--;
      if (kind !== "-") next--;
    }
    hunks.push({ ...hunk, body: `${lines.slice(from, at).join("\n")}\n` });
  }
  return { header: header.length === 0 ? "" : `${header.join("\n")}\n`, hunks };
}

/** The first and last line a hunk changes, counted on one side; its context lines are left out. */
function touched(hunk: Hunk, side: "old" | "new"): [number, number] {
  const other = side === "old" ? "+" : "-";
  let at = side === "old" ? hunk.oldStart : hunk.newStart;
  let first = Infinity;
  let last = -Infinity;
  for (const line of hunk.body.split("\n").slice(1)) {
    const kind = line[0];
    if (kind === "+" || kind === "-") {
      // A line only the other side has sits between two of this one: before `at`, after the one above.
      first = Math.min(first, at);
      last = Math.max(last, kind === other ? at - 1 : at);
    }
    if (kind === " " || (kind !== other && (kind === "+" || kind === "-"))) at++;
  }
  return [Math.min(first, last), Math.max(first, last)];
}

/** The hunks of another diff of the same file that change lines this hunk shows. */
function within(hunk: Hunk, others: Hunk[], side: "old" | "new"): Hunk[] {
  const start = side === "old" ? hunk.oldStart : hunk.newStart;
  const end = start + (side === "old" ? hunk.oldCount : hunk.newCount) - 1;
  return others.filter((other) => {
    const [first, last] = touched(other, side);
    return first <= end && last >= start;
  });
}

/**
 * Applies some of a diff's hunks. Git looks for a hunk first where its header says, which is only right when all
 * the hunks before it are applied too; with some left out it could change the same lines somewhere else.
 */
async function applyHunks(folder: string, header: string, hunks: Hunk[], how: { cached: boolean; reverse: boolean }): Promise<Run> {
  let moved = 0;
  const patch = hunks.map((hunk) => {
    const { oldStart, oldCount, newStart, newCount } = hunk;
    const at = (how.reverse ? newStart : oldStart) + moved;
    moved += how.reverse ? oldCount - newCount : newCount - oldCount;
    if (oldCount === 0 || newCount === 0) return hunk.body;
    const [from, to] = how.reverse ? [at, newStart] : [oldStart, at];
    return hunk.body.replace(/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/, (_, old = "", next = "") => `@@ -${from}${old} +${to}${next} @@`);
  });
  return await git(folder, ["apply", ...(how.cached ? ["--cached"] : []), ...(how.reverse ? ["-R"] : []), "--whitespace=nowarn", "-"], header + patch.join(""));
}

/** What is not staged of a file, and what is: the two halves of its change against the last commit. */
async function halves(folder: string, rel: string) {
  const [unstaged, staged] = await Promise.all([git(folder, [...DIFF, "--", literal(rel)]), git(folder, [...DIFF, "--cached", "--", literal(rel)])]);
  if (unstaged.code !== 0) throw failed(unstaged, "git diff failed");
  if (staged.code !== 0) throw failed(staged, "git diff failed");
  // A file with a conflict has no two halves: git shows it as a diff of three sides.
  const conflict = /^(diff --cc |\* Unmerged path )/m.test(unstaged.out);
  return { conflict, unstaged: hunksOf(unstaged.out), staged: hunksOf(staged.out) };
}

/** The whole diff of one file against the last commit, or all added when it is untracked. */
async function fullDiff(folder: string, rel: string, from: string | null): Promise<{ text: string; tracked: boolean; cut: boolean }> {
  const head = await hasHead(folder);
  const tracked = (await git(folder, ["ls-files", "--error-unmatch", "--", literal(rel)])).code === 0 || (head && (await git(folder, ["cat-file", "-e", `HEAD:./${rel}`])).code === 0);
  // Without its old name a renamed file would read as all new.
  const paths = from === null ? [rel] : [from, rel];
  // `--no-index` answers 1 when the files differ, which they always do here.
  const run = tracked ? await git(folder, [...DIFF, "-M", head ? "HEAD" : EMPTY_TREE, "--", ...paths.map(literal)]) : await git(folder, [...DIFF, "--no-index", "--", "/dev/null", rel]);
  if (run.code !== 0 && !run.cut && (tracked || run.code !== 1)) throw failed(run, "git diff failed");
  // Two files: git no longer takes the one for the other, so this one is new.
  if (from !== null && (run.out.match(/^diff --git /gm)?.length ?? 0) > 1) return await fullDiff(folder, rel, null);
  return { text: run.out, tracked, cut: run.cut };
}

export function readBytes(folder: string, rel: string): Buffer | null {
  try {
    const full = resolve(realpathSync(folder), rel);
    return lstatSync(full).isFile() ? readFileSync(full) : null;
  } catch {
    return null;
  }
}

/** The file's change against the last commit; `from` is its old path when it was renamed. */
export async function diff(folder: string, path: string, from: string | null = null): Promise<FileDiff> {
  const rel = inside(folder, path);
  const full = await fullDiff(folder, rel, from === null ? null : inside(folder, from));
  const cut = full.cut || full.text.length > MAX_DIFF;
  const text = cut ? full.text.slice(0, full.text.lastIndexOf("\n", MAX_DIFF - 1) + 1) : full.text;
  const { hunks } = hunksOf(text);
  let staged: HunkStaged[] = hunks.map(() => "none");
  if (full.tracked && !cut && hunks.length > 0) {
    const half = await halves(folder, rel);
    // The working tree is the new side of the one, the last commit the old side of the other, as they are of this diff.
    if (!half.conflict) staged = hunks.map((hunk) => (within(hunk, half.unstaged.hunks, "new").length === 0 ? "all" : within(hunk, half.staged.hunks, "old").length === 0 ? "none" : "some"));
  }
  const data = readBytes(folder, rel);
  const after = data === null || data.length > MAX_DIFF || data.includes(0) ? null : data.toString("utf8");
  const sides = await unmergedSides(folder, rel);
  return { text, cut, after, staged, unmerged: sides === null ? null : { ...sides, conflicts: conflictsOf(data?.toString("utf8") ?? "") } };
}

/** The places in a text between git's conflict markers; also with the common base in the middle (`merge.conflictStyle`). */
function conflictsOf(text: string): Conflict[] {
  const lines = text.split("\n");
  const found: Conflict[] = [];
  let open: { start: number; base: number | null; middle: number | null } | null = null;
  lines.forEach((raw, index) => {
    const line = raw.replace(/\r$/, "");
    if (/^<{7}( |$)/.test(line)) open = { start: index + 1, base: null, middle: null };
    else if (open === null) return;
    else if (/^\|{7}( |$)/.test(line) && open.middle === null) open.base = index + 1;
    else if (line === "=======" && open.middle === null) open.middle = index + 1;
    else if (/^>{7}( |$)/.test(line) && open.middle !== null) {
      const name = (at: number) => lines[at - 1]!.replace(/\r$/, "").slice(8);
      found.push({ start: open.start, base: open.base, middle: open.middle, end: index + 1, ours: name(open.start), theirs: name(index + 1), text: lines.slice(open.start - 1, index + 1).join("\n") });
      open = null;
    }
  });
  return found;
}

/** Which sides of a conflict have the file; null when it has none. */
async function unmergedSides(folder: string, rel: string): Promise<{ ours: boolean; theirs: boolean } | null> {
  const run = await git(folder, ["ls-files", "--unmerged", "-z", "--", literal(rel)]);
  const stages = run.out.split("\0").map((entry) => entry.match(/^\S+ \S+ (\d)\t/)?.[1]);
  return stages.some(Boolean) ? { ours: stages.includes("2"), theirs: stages.includes("3") } : null;
}

/** Adding a file tells git its conflict is resolved, so one that still has the markers in it must not be added. */
async function refuseConflicts(folder: string, rels: string[]): Promise<void> {
  const run = await git(folder, ["ls-files", "--unmerged", "-z", "--", ...rels]);
  const paths = new Set(run.out.split("\0").filter(Boolean).map((entry) => entry.slice(entry.indexOf("\t") + 1)));
  // One marker left behind is as wrong to commit as all of them. "=======" alone may be a heading's underline.
  const open = [...paths].filter((path) => /^(<{7}|>{7})( |\r?$)/m.test(readBytes(folder, path)?.toString("latin1") ?? ""));
  if (open.length > 0) throw new Error(`resolve the conflicts first: ${open.slice(0, 3).join(", ")}${open.length > 3 ? ` and ${open.length - 3} more` : ""}`);
}

/** Keeps one side of a conflict, or both, one after the other. The last one resolved in a file stages the file. */
export async function resolveConflict(folder: string, path: string, index: number, text: string, take: "ours" | "theirs" | "both"): Promise<void> {
  const rel = inside(folder, path);
  const full = resolve(realpathSync(folder), rel);
  if ((await unmergedSides(folder, rel)) === null || !lstatSync(full, { throwIfNoEntry: false })?.isFile()) throw new Error("that conflict is no longer there; refresh and try again");
  // One character for each byte, so that what is not chosen between stays as it is in any encoding.
  const before = readFileSync(full, "latin1");
  const conflict = conflictsOf(before)[index];
  if (conflict === undefined || Buffer.from(conflict.text, "latin1").toString("utf8") !== text) throw new Error("that conflict is no longer there; refresh and try again");
  const lines = before.split("\n");
  const ours = lines.slice(conflict.start, (conflict.base ?? conflict.middle) - 1);
  const theirs = lines.slice(conflict.middle, conflict.end - 1);
  lines.splice(conflict.start - 1, conflict.end - conflict.start + 1, ...(take === "theirs" ? [] : ours), ...(take === "ours" ? [] : theirs));
  const after = lines.join("\n");
  writeFileSync(full, after, "latin1");
  if (conflictsOf(after).length === 0) await stage(folder, [path]);
}

/** Takes one side's whole file, or deletes it when that side did. */
export async function resolveFile(folder: string, path: string, take: "ours" | "theirs"): Promise<void> {
  const rel = inside(folder, path);
  const sides = await unmergedSides(folder, rel);
  if (sides === null) throw new Error("that conflict is no longer there; refresh and try again");
  const run = sides[take] ? await git(folder, ["checkout", `--${take}`, "--", literal(rel)]) : await git(folder, ["rm", "--quiet", "--", literal(rel)]);
  if (run.code !== 0) throw refusal(run, "could not resolve the conflict");
  if (sides[take]) await add(folder, [literal(rel)]);
}

/** Finds a hunk the page named by its text; it must still be in the file's diff. */
async function hunkOf(folder: string, rel: string, text: string): Promise<{ header: string; hunk: Hunk }> {
  const { header, hunks } = hunksOf((await fullDiff(folder, rel, null)).text);
  const body = typeof text === "string" && text.endsWith("\n") ? text : `${text}\n`;
  const hunk = hunks.find((item) => item.body === body);
  if (hunk === undefined) throw new Error("that change is no longer there; refresh and try again");
  if (/^(new|deleted) file mode/m.test(header)) throw new Error("that change is the whole file; stage or discard the file instead");
  return { header, hunk };
}

/** Puts one hunk in the index as it is on disk. */
export async function stageHunk(folder: string, path: string, text: string): Promise<void> {
  const rel = inside(folder, path);
  const { hunk } = await hunkOf(folder, rel, text);
  const { conflict, unstaged } = await halves(folder, rel);
  if (conflict) throw new Error("resolve the conflict in this file first");
  const hunks = within(hunk, unstaged.hunks, "new");
  if (hunks.length === 0) return;
  const run = await applyHunks(folder, unstaged.header, hunks, { cached: true, reverse: false });
  if (run.code !== 0) throw failed(run, "could not stage that change");
}

/** Takes one hunk out of the index; the file on disk stays as it is. */
export async function unstageHunk(folder: string, path: string, text: string): Promise<void> {
  const rel = inside(folder, path);
  const { hunk } = await hunkOf(folder, rel, text);
  const { conflict, staged } = await halves(folder, rel);
  if (conflict) throw new Error("resolve the conflict in this file first");
  const hunks = within(hunk, staged.hunks, "old");
  if (hunks.length === 0) return;
  const run = await applyHunks(folder, staged.header, hunks, { cached: true, reverse: true });
  if (run.code !== 0) throw failed(run, "could not unstage that change");
}

/** Puts one file back the way the last commit has it; an untracked file is deleted. */
export async function discardFile(folder: string, path: string): Promise<void> {
  const rel = inside(folder, path);
  const head = await hasHead(folder);
  const inHead = head && (await git(folder, ["cat-file", "-e", `HEAD:./${rel}`])).code === 0;
  if (inHead) {
    const run = await git(folder, ["checkout", "HEAD", "--", literal(rel)]);
    if (run.code !== 0) throw failed(run, "could not discard the file");
    return;
  }
  // Not in the last commit: drop it from the index if it is there, then delete the file.
  if ((await git(folder, ["ls-files", "--error-unmatch", "--", literal(rel)])).code === 0) {
    const run = await git(folder, ["rm", "--cached", "--quiet", "-f", "--", literal(rel)]);
    if (run.code !== 0) throw failed(run, "could not discard the file");
  }
  const full = resolve(realpathSync(folder), rel);
  if (existsSync(full) && lstatSync(full).isFile()) unlinkSync(full);
  else if (existsSync(full)) throw new Error("only files can be discarded here");
}

/** Puts one hunk back the way the last commit has it, on disk and in the index, so a commit does not bring it back. */
export async function discardHunk(folder: string, path: string, text: string): Promise<void> {
  const rel = inside(folder, path);
  const { header, hunk } = await hunkOf(folder, rel, text);
  await unstageHunk(folder, rel, text);
  const run = await applyHunks(folder, header, [hunk], { cached: false, reverse: true });
  if (run.code !== 0) throw failed(run, "could not discard that change");
}

export async function stage(folder: string, paths: string[]): Promise<void> {
  const rels = paths.map((path) => literal(inside(folder, path)));
  if (rels.length === 0) return;
  await refuseConflicts(folder, rels);
  await add(folder, rels);
}

async function add(folder: string, rels: string[]): Promise<void> {
  const run = await git(folder, ["add", "-A", "--", ...rels]);
  if (run.code !== 0) throw failed(run, "could not stage");
}

/** A repository inside this one is not a change of this one: these leave such repositories out of "everything". */
export async function withoutNested(folder: string): Promise<string[]> {
  const others = await git(folder, ["ls-files", "-z", "--others", "--exclude-standard", "--", "."]);
  return others.out.split("\0").filter((path) => path.endsWith("/")).map((path) => `:(exclude,literal)${path}`);
}

export async function unstage(folder: string, paths: string[]): Promise<void> {
  const rels = paths.map((path) => literal(inside(folder, path)));
  if (rels.length === 0) return;
  const run = (await hasHead(folder)) ? await git(folder, ["restore", "--staged", "--", ...rels]) : await git(folder, ["rm", "--cached", "--quiet", "-r", "--", ...rels]);
  if (run.code !== 0) throw failed(run, "could not unstage");
}

/** Commits what is staged, or every change in the folder when `all` is set. */
export async function commit(folder: string, message: string, all: boolean): Promise<string> {
  const text = String(message).trim();
  if (text === "") throw new Error("write a commit message first");
  // Its commits are git's to make: one made here would stand between them.
  if ((await operationOf(folder))?.kind === "rebase") throw new Error("a rebase is under way; resolve its conflicts here and continue it in a terminal, or ask the agent to");
  if (all) {
    await refuseConflicts(folder, ["."]);
    await add(folder, [".", ...(await withoutNested(folder))]);
  }
  // Signing runs the program the config names.
  await trusted(folder, "commit");
  const run = await git(folder, ["commit", "-F", "-"], `${text}\n`);
  if (run.code !== 0) throw failed(run, "the commit failed");
  const sha = await git(folder, ["rev-parse", "--short", "HEAD"]);
  return sha.out.trim();
}

/** The branches to switch to, the last worked on first: the local ones, and the remote ones with no local branch. */
export async function branches(folder: string): Promise<Branch[]> {
  const run = await git(folder, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(symref)%09%(committerdate:iso-strict)", "refs/heads", "refs/remotes"]);
  if (run.code !== 0) throw refusal(run, "could not list the branches");
  const found: Branch[] = [];
  for (const line of run.out.split("\n")) {
    const [ref = "", symref, at = ""] = line.split("\t");
    // `origin/HEAD` only points at another branch.
    if (ref === "" || symref) continue;
    const remote = ref.startsWith("refs/remotes/");
    found.push({ ref, name: ref.slice((remote ? "refs/remotes/" : "refs/heads/").length), remote, at });
  }
  const here = new Set(found.filter((branch) => !branch.remote).map((branch) => branch.name));
  return found.filter((branch) => !branch.remote || !here.has(localName(branch)));
}

function localName(branch: Branch): string {
  return branch.remote ? branch.name.slice(branch.name.indexOf("/") + 1) : branch.name;
}

/** Switches to a listed branch. Git carries uncommitted changes over, or refuses when the branch would overwrite them. */
export async function switchBranch(folder: string, ref: string): Promise<void> {
  const branch = (await branches(folder)).find((item) => item.ref === ref);
  if (branch === undefined || branch.name.startsWith("-")) throw new Error("that branch is no longer there; refresh and try again");
  await trusted(folder, "switch");
  const run = await git(folder, branch.remote ? ["switch", "--quiet", "-c", localName(branch), "--track", branch.ref] : ["switch", "--quiet", "--no-guess", branch.name]);
  if (run.code !== 0) throw refusal(run, "could not switch the branch");
}

/** Starts a branch from where the repository stands, uncommitted changes included. */
export async function createBranch(folder: string, name: string): Promise<void> {
  if (name.startsWith("-") || (await git(folder, ["check-ref-format", `refs/heads/${name}`])).code !== 0) throw new Error("that is not a name a branch can have");
  const run = await git(folder, ["switch", "--quiet", "-c", name]);
  if (run.code !== 0) throw refusal(run, "could not make the branch");
}

export async function fetchRemote(folder: string): Promise<void> {
  await trusted(folder, "remote");
  const run = await git(folder, ["fetch", "--quiet"], undefined, NETWORK_TIMEOUT);
  if (run.code !== 0) throw refusal(run, "could not fetch from the remote");
}

/** Takes the upstream's new commits, only when the branch has none of its own: nothing is merged or rebased. */
export async function pull(folder: string): Promise<void> {
  await fetchRemote(folder);
  const run = await git(folder, ["merge", "--quiet", "--ff-only", "@{upstream}"]);
  if (run.code !== 0) throw refusal(run, "could not pull");
}

/** Takes the last commit back: what it changed is staged again, and the files stay as they are. Answers with its message. */
export async function undoCommit(folder: string, sha: string): Promise<string> {
  const run = await git(folder, ["log", "-1", "--no-show-signature", "--format=%H%x1f%P%x1f%B"]);
  const [head = "", parents = "", message = ""] = run.out.split("\x1f");
  if (run.code !== 0 || head !== sha) throw new Error("that is no longer the last commit; refresh and try again");
  if (parents === "") throw new Error("the first commit has nothing before it to go back to");
  if (parents.includes(" ")) throw new Error("the last commit is a merge; undo it in a terminal");
  if ((await operationOf(folder)) !== null) throw new Error("finish what git is in the middle of first");
  const pushed = await git(folder, ["for-each-ref", "--count=1", `--contains=${head}`, "refs/remotes"]);
  if (pushed.out.trim() !== "") throw new Error("that commit is already on the remote");
  const reset = await git(folder, ["reset", "--soft", parents]);
  if (reset.code !== 0) throw failed(reset, "could not undo the commit");
  return message.trim();
}

/**
 * Sends the branch to the branch of the same name on its remote, and never forces it. A branch made from
 * `origin/main` follows that one, and must not land in it.
 */
export async function push(folder: string): Promise<void> {
  const branch = (await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"])).out.trim();
  if (branch === "") throw new Error("switch to a branch first");
  const setting = async (key: string) => (await git(folder, ["config", "--get", key])).out.trim();
  const remotes = (await git(folder, ["remote"])).out.split("\n").filter(Boolean);
  const followed = await setting(`branch.${branch}.remote`);
  const named = (await setting(`branch.${branch}.pushRemote`)) || (await setting("remote.pushDefault")) || followed;
  const remote = remotes.includes(named) ? named : remotes.length === 1 ? remotes[0]! : remotes.includes("origin") ? "origin" : null;
  if (remote === null) throw new Error(remotes.length === 0 ? "this repository has no remote to push to" : "git does not know which remote to push to; push once in a terminal");
  await trusted(folder, "remote");
  const ref = `refs/heads/${branch}`;
  // Follow it from now on, unless the branch takes its commits from another remote on purpose.
  const follow = remotes.includes(followed) && followed !== remote ? [] : ["--set-upstream"];
  const run = await git(folder, ["push", "--quiet", "--no-force", ...follow, "--", remote, `${ref}:${ref}`], undefined, PUSH_TIMEOUT);
  if (run.code === 0) return;
  if (/\[rejected\]|non-fast-forward|fetch first/.test(run.err)) throw new Error("the remote has commits this branch does not; pull first");
  throw refusal(run, "could not push");
}
