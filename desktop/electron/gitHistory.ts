// What a repository keeps besides the changes on disk, for the Changes panel: its commits, who wrote each line,
// and the changes put aside. Run the way git.ts runs git, in the folder it checked.
import { DIFF, each, EMPTY_TREE, failed, git, hasHead, inside, literal, MAX_DIFF, readBytes, refusal, withoutNested, type ChangedFile, type ChangeGroup, type FileDiff } from "./git.ts";

const PAGE = 50;

export interface Commit {
  sha: string;
  subject: string;
  author: string;
  at: string;
  /** What the file was called then, in the history of one file. */
  path: string | null;
}

export interface CommitDetail extends Commit {
  message: string;
  files: ChangedFile[];
}

export interface Stash {
  sha: string;
  subject: string;
  at: string;
}

export interface Blame {
  commits: Commit[];
  /** For each line, from the first: which of the commits it is from. */
  lines: number[];
}

/** A commit the page named; only a full name gets to git, so it is never read as an option or a range. */
async function known(folder: string, sha: string): Promise<string> {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) || (await git(folder, ["cat-file", "-e", `${sha}^{commit}`])).code !== 0) throw new Error("that commit is no longer there; refresh and try again");
  return sha;
}

/** Fifty commits, the last first: of the branch, or of one file under the names it had. */
export async function log(folder: string, path: string | null, skip: number): Promise<{ commits: Commit[]; more: boolean }> {
  const rel = path === null ? null : inside(folder, path);
  if (!(await hasHead(folder))) return { commits: [], more: false };
  // Below the repository's top only what touched the folder is its history; at the top that would leave out empty merges.
  const below = (await git(folder, ["rev-parse", "--show-prefix"])).out.trim() !== "";
  const run = await git(folder, ["log", "--no-show-signature", "--format=%x1e%H%x1f%an%x1f%aI%x1f%s%x1f", `--skip=${Math.max(0, Math.trunc(skip) || 0)}`, `-n${PAGE + 1}`, ...(rel !== null ? ["--follow", "--name-only", "--relative", "--", literal(rel)] : below ? ["--", "."] : [])]);
  if (run.code !== 0) throw refusal(run, "could not read the history");
  const commits = run.out
    .split("\x1e")
    .slice(1)
    .map((entry) => {
      const [sha = "", author = "", at = "", subject = "", names = ""] = entry.split("\x1f");
      return { sha, author, at, subject, path: names.trim().split("\n")[0] || rel };
    });
  return { commits: commits.slice(0, PAGE), more: commits.length > PAGE };
}

/** What a commit is compared with: its first parent, or nothing. A stash keeps the untracked files in a third parent. */
async function ends(folder: string, sha: string): Promise<{ base: string; untracked: string | null }> {
  const parents = (await git(folder, ["log", "-1", "--no-show-signature", "--format=%P", sha])).out.trim().split(" ").filter(Boolean);
  const third = parents.length === 3 ? parents[2]! : null;
  const kept = third !== null && (await git(folder, ["log", "-1", "--no-show-signature", "--format=%P%s", third])).out.startsWith("untracked files on ");
  return { base: parents[0] ?? EMPTY_TREE, untracked: kept ? third : null };
}

/** `tip` is null for the files as they are on disk. */
async function filesBetween(folder: string, base: string, tip: string | null, untracked: boolean): Promise<ChangedFile[]> {
  const [names, counts] = await Promise.all(["--name-status", "--numstat"].map((what) => git(folder, [...DIFF.slice(0, 3), what, "-z", "-M", "--relative", base, ...(tip === null ? [] : [tip]), "--", "."])));
  if (names!.code !== 0) throw failed(names!, "could not read what changed");
  const files = new Map<string, ChangedFile>();
  const fields = names!.out.split("\0");
  for (let at = 0; at + 1 < fields.length; ) {
    const kind = fields[at++]![0]!;
    const from = kind === "R" ? fields[at++]! : null;
    const path = fields[at++]!;
    const group: ChangeGroup = untracked ? "untracked" : kind === "D" ? "deleted" : kind === "A" || kind === "R" ? "added" : "modified";
    files.set(path, { path, from, group, staged: false, unstaged: false, added: 0, removed: 0, binary: false });
  }
  const parts = counts!.out.split("\0");
  for (let at = 0; at < parts.length; at++) {
    const match = parts[at]!.match(/^(-|\d+)\t(-|\d+)\t([^]*)$/);
    if (match === null) continue;
    // A rename: its two names come as fields of their own.
    const path = match[3] === "" ? parts[(at += 2)]! : match[3]!;
    const file = files.get(path);
    if (file !== undefined) Object.assign(file, { binary: match[1] === "-", added: Number(match[1]) || 0, removed: Number(match[2]) || 0 });
  }
  return [...files.values()];
}

/** A commit or a stash, with the files it changed. */
export async function commitDetail(folder: string, name: string): Promise<CommitDetail> {
  const sha = await known(folder, name);
  const run = await git(folder, ["log", "-1", "--no-show-signature", "--format=%an%x1f%aI%x1f%s%x1f%B", sha]);
  const [author = "", at = "", subject = "", message = ""] = run.out.split("\x1f");
  const { base, untracked } = await ends(folder, sha);
  const files = await filesBetween(folder, base, sha, false);
  if (untracked !== null) files.push(...(await filesBetween(folder, EMPTY_TREE, untracked, true)));
  return { sha, author, at, subject, path: null, message: message.trim(), files };
}

/** One file of a commit or a stash, as it was changed there. */
export async function commitDiff(folder: string, name: string, path: string, from: string | null): Promise<FileDiff> {
  const sha = await known(folder, name);
  const rel = inside(folder, path);
  const { base, untracked } = await ends(folder, sha);
  const between = (older: string, tip: string) => git(folder, [...DIFF, "-M", "--relative", older, tip, "--", ...(from === null ? [] : [literal(inside(folder, from))]), literal(rel)]);
  let tip = sha;
  let run = await between(base, sha);
  if (run.out === "" && untracked !== null) run = await between(EMPTY_TREE, (tip = untracked));
  if (run.code !== 0 && !run.cut) throw failed(run, "git diff failed");
  const cut = run.cut || run.out.length > MAX_DIFF;
  const text = cut ? run.out.slice(0, run.out.lastIndexOf("\n", MAX_DIFF - 1) + 1) : run.out;
  const size = Number((await git(folder, ["cat-file", "-s", `${tip}:./${rel}`])).out);
  const file = size > 0 && size <= MAX_DIFF ? await git(folder, ["cat-file", "blob", `${tip}:./${rel}`]) : null;
  return { text, cut, after: file === null || file.code !== 0 || file.out.includes("\0") ? null : file.out, staged: [], unmerged: null };
}

/** One file of a session's work, with its change since the work began. */
export interface WorkFile extends ChangedFile {
  text: string;
  /** `text` ends early, or was not read at all: the file or the whole work is too long. */
  cut: boolean;
}

/** All a session did, committed or not. */
export interface Work {
  /** The commit it is compared with. */
  since: string;
  files: WorkFile[];
}

/** Of one file, and of all of them, no more text than this is read: it is to be told, not kept. */
const MAX_FILE = 200_000;
const MAX_WORK = 4_000_000;

/** Where the work began: at the commit the branch left `base` at, or with no base at the last commit. */
async function beginning(folder: string, base: string | null): Promise<string> {
  if (!(await hasHead(folder))) return EMPTY_TREE;
  // A full ref or a commit, so it is never read as an option or a range.
  if (base !== null && (!/^(refs\/(heads|remotes)\/[^\s:^~?*[\\]+|[0-9a-f]{40}([0-9a-f]{24})?)$/.test(base) || base.includes(".."))) throw new Error("that is not a branch to compare with");
  const run = await git(folder, base === null ? ["rev-parse", "HEAD"] : ["merge-base", base, "HEAD"]);
  if (run.code !== 0) throw refusal(run, "could not find where this work began");
  return run.out.trim();
}

/** What a branch changed since it left its base, both as commits that are here. Reads objects only: no file of the folder. */
export async function between(folder: string, base: string, head: string): Promise<Work> {
  if (![base, head].every((sha) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha))) throw new Error("that is not a commit");
  const run = await git(folder, ["merge-base", base, head]);
  if (run.code !== 0) throw refusal(run, "could not find where this work began");
  const since = run.out.trim();
  const files: WorkFile[] = (await filesBetween(folder, since, head, false)).map((file) => ({ ...file, text: "", cut: false }));
  return { since, files: await withText(folder, files, [since, head]) };
}

/** Everything that changed since the work began, the new files too, each with its diff. */
export async function work(folder: string, base: string | null): Promise<Work> {
  const since = await beginning(folder, base);
  const listed = await git(folder, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."]);
  if (listed.code !== 0) throw refusal(listed, "could not read the new files");
  // A folder here is a repository of its own, with changes of its own.
  const fresh = listed.out.split("\0").filter((path) => path !== "" && !path.endsWith("/"));
  const tracked = await filesBetween(folder, since, null, false);
  const files: WorkFile[] = [...tracked, ...fresh.map((path): ChangedFile => ({ path, from: null, group: "untracked", staged: false, unstaged: true, added: 0, removed: 0, binary: false }))].map((file) => ({ ...file, text: "", cut: false }));
  return { since, files: await withText(folder, files, [since]) };
}

/** The files with their diffs, in order. `range` is a commit and what it is compared with: another, or the files on disk. */
async function withText(folder: string, files: WorkFile[], range: string[]): Promise<WorkFile[]> {
  let left = MAX_WORK;
  await each(files, async (file) => {
    if (file.binary) return;
    if (left <= 0) {
      file.cut = true;
      return;
    }
    const isNew = file.group === "untracked";
    if (isNew) {
      const data = readBytes(folder, file.path);
      if (data === null || data.subarray(0, 8000).includes(0)) {
        file.binary = true;
        return;
      }
    }
    const run = isNew
      ? await git(folder, [...DIFF, "--no-index", "--", "/dev/null", file.path])
      : await git(folder, [...DIFF, "-M", "--relative", ...range, "--", ...(file.from === null ? [] : [literal(file.from)]), literal(file.path)]);
    // `--no-index` answers 1 when the files differ, which they do unless the new one is empty.
    if (run.code !== 0 && !run.cut && !(isNew && run.code === 1)) throw failed(run, "git diff failed");
    if (isNew) file.added = run.out.split("\n").filter((line) => line.startsWith("+")).length - (run.out === "" ? 0 : /^\+\+\+ /m.test(run.out) ? 1 : 0);
    file.cut = run.cut || run.out.length > MAX_FILE;
    file.text = file.cut ? run.out.slice(0, run.out.lastIndexOf("\n", MAX_FILE - 1) + 1) : run.out;
    left -= file.text.length;
  });
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Who wrote each line of a file: as the last commit has it, or as it was before a given commit. */
export async function blame(folder: string, path: string, before: string | null): Promise<Blame> {
  const rel = inside(folder, path);
  const at = before === null ? "HEAD" : (await ends(folder, await known(folder, before))).base;
  if (at === EMPTY_TREE) return { commits: [], lines: [] };
  const read = (env?: NodeJS.ProcessEnv) => git(folder, ["blame", "--porcelain", at, "--", rel], undefined, undefined, env);
  let run = await read();
  // Git gives up when the person's own settings name a list of commits to look through that this repository does
  // not have. No option takes the name back, so those settings are left out.
  if (run.code !== 0 && /could not open object name list/.test(run.err)) {
    const again = await read({ GIT_CONFIG_GLOBAL: "/dev/null" });
    if (again.code === 0) run = again;
  }
  if (run.code !== 0 || run.cut) throw refusal(run, "could not tell who wrote this file");
  const commits: Commit[] = [];
  const index = new Map<string, number>();
  const lines: number[] = [];
  let current = -1;
  for (const line of run.out.split("\n")) {
    const head = line.match(/^([0-9a-f]{40,64}) \d+ (\d+)/);
    if (head !== null) {
      if (!index.has(head[1]!)) index.set(head[1]!, commits.push({ sha: head[1]!, author: "", at: "", subject: "", path: null }) - 1);
      current = index.get(head[1]!)!;
      lines[Number(head[2]) - 1] = current;
    } else if (current >= 0 && !line.startsWith("\t")) {
      const commit = commits[current]!;
      if (line.startsWith("author ")) commit.author = line.slice(7);
      else if (line.startsWith("author-time ")) commit.at = new Date(Number(line.slice(12)) * 1000).toISOString();
      else if (line.startsWith("summary ")) commit.subject = line.slice(8);
    }
  }
  return { commits, lines };
}

/** What was put aside, the last first. */
export async function stashes(folder: string): Promise<Stash[]> {
  const run = await git(folder, ["stash", "list", "--no-show-signature", "--format=%H%x1f%cI%x1f%gs"]);
  if (run.code !== 0) throw refusal(run, "could not list the stashes");
  return run.out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", at = "", subject = ""] = line.split("\x1f");
      return { sha, at, subject };
    });
}

/** Puts every change aside, new files too, and leaves the folder as the last commit has it. */
export async function stash(folder: string, message: string): Promise<void> {
  const below = (await git(folder, ["rev-parse", "--show-prefix"])).out.trim() !== "";
  const nested = await withoutNested(folder);
  const text = String(message).trim();
  const run = await git(folder, ["stash", "push", "--include-untracked", ...(text === "" ? [] : ["-m", text]), ...(below || nested.length > 0 ? ["--", ".", ...nested] : [])]);
  if (run.code !== 0) throw refusal(run, "could not stash the changes");
  if (/^No local changes to save/m.test(run.out)) throw new Error("there is nothing to stash");
}

/** Stashes are numbered from the last one, so a number the page saw may stand for another by now. */
async function place(folder: string, sha: string): Promise<string> {
  const at = (await stashes(folder)).findIndex((item) => item.sha === sha);
  if (at < 0) throw new Error("that stash is no longer there; refresh and try again");
  return `stash@{${at}}`;
}

/** Brings the changes back; `drop` takes the stash off the list once they are. */
export async function applyStash(folder: string, sha: string, drop: boolean): Promise<void> {
  const run = await git(folder, ["stash", drop ? "pop" : "apply", "--quiet", await place(folder, sha)]);
  if (run.code === 0) return;
  if ((await git(folder, ["ls-files", "--unmerged"])).out !== "") throw new Error("the stash came back with conflicts; resolve them, the stash is still on the list");
  throw refusal(run, "could not bring the stash back");
}

export async function dropStash(folder: string, sha: string): Promise<void> {
  const run = await git(folder, ["stash", "drop", "--quiet", await place(folder, sha)]);
  if (run.code !== 0) throw refusal(run, "could not delete the stash");
}
