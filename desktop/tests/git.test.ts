// Git for the Changes tab, on real repositories in a throwaway folder.
// Run with `npm test` (Node runs the TypeScript directly).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { branches, commit, createBranch, fetchRemote, pull, repositories, repositoryFolder, status, switchBranch } from "../electron/git.ts";

// Nothing of the person's own git settings (signing, hooks) reaches the tests.
Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" });

const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function workspace(t: TestContext): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "plural-git-")));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function repo(folder: string, path: string): string {
  const full = join(folder, path);
  mkdirSync(full, { recursive: true });
  run(full, "init", "-q", "-b", "main");
  writeFileSync(join(full, "a.txt"), "one\n");
  run(full, "add", ".");
  run(full, "commit", "-qm", "first");
  return full;
}

test("the repositories of a folder that is none itself are listed with what changed in each", async (t) => {
  const folder = workspace(t);
  repo(folder, "clean");
  writeFileSync(join(repo(folder, "edited"), "a.txt"), "two\n");
  writeFileSync(join(repo(folder, "group/fresh"), "b.txt"), "new\n");
  rmSync(join(repo(folder, "gone"), "a.txt"));
  repo(folder, "node_modules/dependency");
  repo(folder, ".hidden");
  // A `.git` with nothing in it is no repository, and git must not take the one above for it.
  mkdirSync(join(folder, "broken/.git"), { recursive: true });
  const found = await repositories(folder);
  assert.deepEqual(
    found.map((item) => [item.path, item.branch, item.changed, item.state]),
    [
      ["clean", "main", 0, "clean"],
      ["edited", "main", 1, "modified"],
      ["gone", "main", 1, "deleted"],
      ["group/fresh", "main", 1, "added"],
    ],
  );
});

test("a folder that is a repository comes first, and the ones inside it are not its changes", async (t) => {
  const folder = workspace(t);
  repo(folder, "");
  repo(folder, "inner");
  const found = await repositories(folder);
  assert.deepEqual(found.map((item) => [item.path, item.changed]), [["", 0], ["inner", 0]]);
  writeFileSync(join(folder, "b.txt"), "b\n");
  await commit(folder, "add b", true);
  assert.equal(run(folder, "ls-files"), "a.txt\nb.txt");
  const now = await status(folder);
  assert.deepEqual(now.repo && now.files, []);
});

test("a folder with no repository lists none", async (t) => {
  const folder = workspace(t);
  assert.deepEqual(await repositories(folder), []);
  assert.deepEqual(await status(folder), { repo: false });
});

test("a conflict is what a repository shows first", async (t) => {
  const folder = workspace(t);
  const full = repo(folder, "api");
  run(full, "switch", "-qc", "other");
  writeFileSync(join(full, "a.txt"), "theirs\n");
  run(full, "commit", "-qam", "theirs");
  run(full, "switch", "-q", "main");
  writeFileSync(join(full, "a.txt"), "ours\n");
  run(full, "commit", "-qam", "ours");
  assert.throws(() => run(full, "merge", "other"));
  assert.equal((await repositories(folder))[0]!.state, "conflict");
});

test("only a repository inside the folder is worked in", (t) => {
  const folder = workspace(t);
  const outside = repo(workspace(t), "secret");
  const project = join(folder, "project");
  repo(project, "api");
  mkdirSync(join(project, "plain"));
  repo(folder, "beside");
  symlinkSync(outside, join(project, "link"));
  assert.equal(repositoryFolder(project, ""), project);
  assert.equal(repositoryFolder(project, "api"), join(project, "api"));
  for (const path of ["../beside", outside, "link", "plain", "missing", "api/../../beside", "api\0"]) assert.throws(() => repositoryFolder(project, path), path);
});

test("looking at a repository does not run the file monitor its config names", async (t) => {
  const folder = workspace(t);
  const full = repo(folder, "api");
  const mark = join(folder, "ran");
  run(full, "config", "core.fsmonitor", `touch '${mark}'; false`);
  await repositories(folder);
  await status(full);
  assert.equal(existsSync(mark), false);
});

test("switching carries changes over, and is refused by name when it would lose them", async (t) => {
  const full = repo(workspace(t), "api");
  await createBranch(full, "feature/one");
  assert.equal(run(full, "branch", "--show-current"), "feature/one");
  writeFileSync(join(full, "a.txt"), "feature\n");
  await commit(full, "feature", true);
  writeFileSync(join(full, "b.txt"), "untracked\n");
  await switchBranch(full, "refs/heads/main");
  assert.equal(readFileSync(join(full, "b.txt"), "utf8"), "untracked\n");
  writeFileSync(join(full, "a.txt"), "mine\n");
  await assert.rejects(switchBranch(full, "refs/heads/feature/one"), /commit or discard your changes first.*a\.txt/);
  assert.equal(readFileSync(join(full, "a.txt"), "utf8"), "mine\n");
  await assert.rejects(switchBranch(full, "refs/heads/nope"), /no longer there/);
  for (const name of ["-f", "a..b", "", "main"]) await assert.rejects(createBranch(full, name), name);
});

test("a remote's branches are offered once, followed when picked, and pulled only forward", async (t) => {
  const folder = workspace(t);
  const origin = repo(folder, "origin");
  run(origin, "branch", "feature/two");
  run(folder, "clone", "-q", origin, "copy");
  const copy = join(folder, "copy");
  assert.deepEqual((await branches(copy)).map((item) => [item.name, item.remote]), [["main", false], ["origin/feature/two", true]]);
  await switchBranch(copy, "refs/remotes/origin/feature/two");
  assert.deepEqual((await branches(copy)).map((item) => item.name).sort(), ["feature/two", "main"]);

  await switchBranch(copy, "refs/heads/main");
  writeFileSync(join(origin, "a.txt"), "newer\n");
  run(origin, "commit", "-qam", "newer");
  await fetchRemote(copy);
  const behind = await status(copy);
  assert.equal(behind.repo && behind.behind, 1);
  await pull(copy);
  assert.equal(readFileSync(join(copy, "a.txt"), "utf8"), "newer\n");

  run(copy, "commit", "-q", "--allow-empty", "-m", "mine");
  run(origin, "commit", "-q", "--allow-empty", "-m", "theirs");
  const before = run(copy, "rev-parse", "HEAD");
  await assert.rejects(pull(copy));
  assert.equal(run(copy, "rev-parse", "HEAD"), before);
});
