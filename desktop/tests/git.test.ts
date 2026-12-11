// Git for the Changes tab, on real repositories in a throwaway folder.
// Run with `npm test` (Node runs the TypeScript directly).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseDiff } from "../../app/src/lib/diff.ts";
import { branches, commit, createBranch, diff, discardHunk, fetchRemote, pull, repositories, repositoryFolder, stageHunk, status, switchBranch, unstageHunk } from "../electron/git.ts";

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

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`);
const text = (lines: string[]) => `${lines.join("\n")}\n`;
/** The hunks of a diff, as the page cuts them out and sends one back. */
const hunks = (from: string) => parseDiff(from).hunks;

/** A repository whose a.txt has `before` committed and `after` on disk. */
function edited(t: TestContext, before: string[], after: string[], below = ""): string {
  const folder = repo(workspace(t), "");
  const at = join(folder, below);
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "a.txt"), text(before));
  run(folder, "add", ".");
  run(folder, "commit", "-qm", "before");
  writeFileSync(join(at, "a.txt"), text(after));
  return at;
}

test("a hunk is staged and unstaged by itself, also in a folder below the repository's top", async (t) => {
  for (const below of ["", "sub/deeper"]) {
    const after = numbered(40);
    after[1] = "two";
    after.splice(20, 0, "new a", "new b");
    after[39] = "near the end";
    const folder = edited(t, numbered(40), after, below);
    const first = await diff(folder, "a.txt");
    assert.deepEqual(first.staged, ["none", "none", "none"]);
    assert.equal(first.after, text(after));
    await stageHunk(folder, "a.txt", hunks(first.text)[1]!);
    assert.deepEqual((await diff(folder, "a.txt")).staged, ["none", "all", "none"]);
    const index = numbered(40);
    index.splice(20, 0, "new a", "new b");
    assert.equal(run(folder, "show", ":./a.txt"), index.join("\n"));
    await stageHunk(folder, "a.txt", hunks(first.text)[2]!);
    await stageHunk(folder, "a.txt", hunks(first.text)[0]!);
    assert.equal(run(folder, "show", ":./a.txt"), after.join("\n"));
    await unstageHunk(folder, "a.txt", hunks(first.text)[0]!);
    assert.deepEqual((await diff(folder, "a.txt")).staged, ["none", "all", "all"]);
    assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), text(after));
  }
});

test("a hunk edited again after it was staged is partly staged, and staging it takes the rest", async (t) => {
  const after = numbered(20);
  after[9] = "ten";
  const folder = edited(t, numbered(20), after);
  run(folder, "add", "a.txt");
  after[10] = "eleven";
  writeFileSync(join(folder, "a.txt"), text(after));
  const { text: shown, staged } = await diff(folder, "a.txt");
  assert.deepEqual(staged, ["some"]);
  await stageHunk(folder, "a.txt", hunks(shown)[0]!);
  assert.equal(run(folder, "show", ":a.txt"), after.join("\n"));
  await unstageHunk(folder, "a.txt", hunks(shown)[0]!);
  assert.equal(run(folder, "show", ":a.txt"), numbered(20).join("\n"));
});

test("among blocks that read the same, the hunk that was picked is the one that changes", async (t) => {
  const block = ["if (x) {", "  a()", "  b()", "  c()", "}", "", "", ""];
  const before = Array.from({ length: 6 }, () => block).flat();
  // Lines added on top move every block down by exactly one block.
  const after = [...block.map((line) => `// ${line}`), ...before.map((line) => (line === "  b()" ? "  B()" : line))];
  const folder = edited(t, before, after);
  const all = hunks((await diff(folder, "a.txt")).text);
  const picked = all.length - 2;
  await stageHunk(folder, "a.txt", all[picked]!);
  const staged = (await diff(folder, "a.txt")).staged;
  assert.deepEqual(staged.map((state, index) => (state === "none" ? null : index)).filter((index) => index !== null), [picked]);
  // Discarding it takes it out of the index too, or the next commit would bring it back.
  await discardHunk(folder, "a.txt", all[picked]!);
  assert.equal(run(folder, "diff", "--cached"), "");
  const want = [...after];
  want[after.map((line, index) => (line === "  B()" ? index : -1)).filter((index) => index >= 0).at(-2)!] = "  b()";
  assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), text(want));
  await assert.rejects(discardHunk(folder, "a.txt", all[picked]!), /no longer there/);
});

test("a renamed file shows what changed in it, not all of it", async (t) => {
  const folder = edited(t, numbered(20), numbered(20));
  run(folder, "mv", "a.txt", "b.txt");
  writeFileSync(join(folder, "b.txt"), text([...numbered(20), "more"]));
  const { text: shown } = await diff(folder, "b.txt", "a.txt");
  assert.deepEqual(shown.split("\n").filter((line) => /^[+-](?![+-])/.test(line)), ["+more"]);
  await assert.rejects(diff(folder, "b.txt", "../a.txt"), /not in the project folder/);
});

test("a diff too long to read ends at a whole line and says so", async (t) => {
  const folder = repo(workspace(t), "");
  writeFileSync(join(folder, "long.txt"), text(numbered(200_000)));
  const long = await diff(folder, "long.txt");
  assert.equal(long.cut, true);
  assert.match(long.text, /\n\+line \d+\n$/);
  assert.equal((await diff(folder, "long.txt")).text.length <= 2_000_000, true);
  // Longer than is taken from git at all.
  writeFileSync(join(folder, "a.txt"), text(Array.from({ length: 40 }, (_, index) => String(index).repeat(1_000_000))));
  assert.equal((await diff(folder, "a.txt")).cut, true);
});

test("a file with a conflict has no hunks to stage", async (t) => {
  const folder = edited(t, numbered(10), numbered(10).map((line, index) => (index === 4 ? "mine" : line)));
  run(folder, "commit", "-qam", "mine");
  run(folder, "switch", "-q", "-c", "other", "HEAD~");
  writeFileSync(join(folder, "a.txt"), text(numbered(10).map((line, index) => (index === 4 ? "theirs" : line))));
  run(folder, "commit", "-qam", "theirs");
  assert.throws(() => run(folder, "merge", "main"));
  const { text: shown, staged } = await diff(folder, "a.txt");
  assert.deepEqual(staged, ["none"]);
  await assert.rejects(stageHunk(folder, "a.txt", hunks(shown)[0]!), /resolve the conflict/);
});

test("a hunk without a newline at its end, one that only deletes, and one with Windows line ends go both ways", async (t) => {
  const cases: [string, string][] = [
    ["one\ntwo", "one\n2"],
    ["one\ntwo", "one\ntwo\n"],
    ["one\ntwo\n", "one\ntwo"],
    [text(numbered(20)), text(numbered(20).filter((line) => line !== "line 9" && line !== "line 10"))],
    [text(numbered(5)), text(numbered(5).slice(1))],
    [text(numbered(5)), text(numbered(5).slice(0, -1))],
    [text(numbered(5)), ""],
    [numbered(9).join("\r\n"), numbered(9).join("\r\n").replace("line 4", "four")],
    ["-- a\n++ b\n@@ c\n", "-- a\n++ B\n"],
  ];
  for (const [before, after] of cases) {
    const folder = repo(workspace(t), "");
    const file = join(folder, "a.txt");
    const index = () => execFileSync("git", ["show", ":a.txt"], { cwd: folder, encoding: "utf8" });
    writeFileSync(file, before);
    run(folder, "commit", "-qam", "before");
    writeFileSync(file, after);
    const all = hunks((await diff(folder, "a.txt")).text);
    assert.equal(all.length, 1);
    await stageHunk(folder, "a.txt", all[0]!);
    assert.equal(index(), after);
    assert.deepEqual((await diff(folder, "a.txt")).staged, ["all"]);
    await unstageHunk(folder, "a.txt", all[0]!);
    assert.equal(index(), before);
    await stageHunk(folder, "a.txt", all[0]!);
    await discardHunk(folder, "a.txt", all[0]!);
    assert.equal(index(), before);
    assert.equal(readFileSync(file, "utf8"), before);
  }
});
