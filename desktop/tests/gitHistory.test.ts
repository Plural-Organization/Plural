// The history, blame and stashes of the Changes panel, on real repositories in a throwaway folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { status } from "../electron/git.ts";
import { applyStash, between, blame, commitDetail, commitDiff, dropStash, log, stash, stashes, work } from "../electron/gitHistory.ts";

Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" });

const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

/** A repository; `save` writes files (null deletes one) and commits them. */
function repo(t: TestContext) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "plural-history-")));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  run(folder, "init", "-q", "-b", "main");
  const write = (files: Record<string, string | null>) => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) rmSync(join(folder, path));
      else {
        mkdirSync(join(folder, path, ".."), { recursive: true });
        writeFileSync(join(folder, path), content);
      }
    }
  };
  const save = (message: string, files: Record<string, string | null>) => {
    write(files);
    run(folder, "add", "-A");
    run(folder, "commit", "-q", "--allow-empty", "-m", message);
    return run(folder, "rev-parse", "HEAD");
  };
  return { folder, write, save };
}

const changed = async (folder: string) => {
  const now = await status(folder);
  assert.ok(now.repo);
  return now.files.map((file) => `${file.group} ${file.path}`);
};

test("the history lists commits a page at a time, and one file's under its older names", async (t) => {
  const { folder, save } = repo(t);
  assert.deepEqual(await log(folder, null, 0), { commits: [], more: false });
  save("first", { "old name.txt": "1\n2\n3\n4\n" });
  save("move", { "old name.txt": null, "имя.txt": "1\n2\n3\n4\n" });
  save("edit", { "имя.txt": "1\n2\n3\n5\n" });
  for (let index = 0; index < 60; index++) run(folder, "commit", "-q", "--allow-empty", "-m", `empty ${index}`);
  const page = await log(folder, null, 0);
  assert.deepEqual([page.commits.length, page.more, page.commits[0]!.subject, page.commits[0]!.author], [50, true, "empty 59", "T"]);
  const rest = await log(folder, null, 50);
  assert.deepEqual([rest.commits.length, rest.more, rest.commits.at(-1)!.subject], [13, false, "first"]);
  assert.deepEqual((await log(folder, "имя.txt", 0)).commits.map((item) => [item.subject, item.path]), [["edit", "имя.txt"], ["move", "имя.txt"], ["first", "old name.txt"]]);
  await assert.rejects(log(folder, "../x", 0), /not in the project folder/);
});

test("a commit shows the files it changed against its first parent, and the first one shows all", async (t) => {
  const { folder, save } = repo(t);
  const first = save("first", { "a.txt": "1\n2\n3\n4\n", "b.txt": "b\n", "c.txt": "c\n" });
  const second = save("second\n\nbody", { "a.txt": null, "d/a.txt": "1\n2\n3\n4\n5\n", "b.txt": null, "c.txt": "C\n", "e.bin": "\0x" });
  const root = await commitDetail(folder, first);
  assert.deepEqual(root.files.map((file) => [file.group, file.path, file.added]), [["added", "a.txt", 4], ["added", "b.txt", 1], ["added", "c.txt", 1]]);
  const detail = await commitDetail(folder, second);
  assert.equal(detail.message, "second\n\nbody");
  assert.deepEqual(detail.files.map(({ group, path, from, added, removed, binary }) => [group, path, from, added, removed, binary]), [
    ["deleted", "b.txt", null, 0, 1, false],
    ["modified", "c.txt", null, 1, 1, false],
    ["added", "d/a.txt", "a.txt", 1, 0, false],
    ["added", "e.bin", null, 0, 0, true],
  ]);
  writeFileSync(join(folder, "c.txt"), "on disk\n");
  const diff = await commitDiff(folder, second, "c.txt", null);
  assert.match(diff.text, /-c\n\+C\n$/);
  assert.equal(diff.after, "C\n");
  assert.deepEqual((await commitDiff(folder, second, "d/a.txt", "a.txt")).text.match(/^[+-][^+-].*/gm), ["+5"]);
  for (const bad of ["HEAD", "--output=x", first.slice(0, 8), "0".repeat(40)]) await assert.rejects(commitDetail(folder, bad), /no longer there/);
  run(folder, "checkout", "-q", "c.txt");
  run(folder, "switch", "-qc", "side", first);
  save("side", { "s.txt": "s\n" });
  run(folder, "merge", "-q", "-m", "merged", "main");
  assert.deepEqual((await commitDetail(folder, run(folder, "rev-parse", "HEAD"))).files.map((file) => file.path), ["b.txt", "c.txt", "d/a.txt", "e.bin"]);
});

test("a folder below the repository's top has its own history, with names from there", async (t) => {
  const { folder, save } = repo(t);
  save("inside", { "sub/a.txt": "a\n" });
  const both = save("both", { "sub/a.txt": "b\n", "top.txt": "t\n" });
  save("outside", { "top.txt": "u\n" });
  const sub = join(folder, "sub");
  assert.deepEqual((await log(sub, null, 0)).commits.map((item) => item.subject), ["both", "inside"]);
  assert.deepEqual((await log(sub, "a.txt", 0)).commits.map((item) => item.path), ["a.txt", "a.txt"]);
  assert.deepEqual((await commitDetail(sub, both)).files.map((file) => file.path), ["a.txt"]);
  const diff = await commitDiff(sub, both, "a.txt", null);
  assert.match(diff.text, /-a\n\+b\n$/);
  assert.equal(diff.after, "b\n");
  assert.equal((await blame(sub, "a.txt", null)).commits[0]!.subject, "both");
});

test("blame tells each line's commit, also before a commit and with a broken list of ones to skip", async (t) => {
  const { folder, save } = repo(t);
  save("first", { "a.txt": "1\n2\n3\n" });
  const second = save("second", { "a.txt": "1\ntwo\n3\n" });
  const of = async (before: string | null) => {
    const { commits, lines } = await blame(folder, "a.txt", before);
    return lines.map((at) => commits[at]!.subject);
  };
  assert.deepEqual(await of(null), ["first", "second", "first"]);
  assert.deepEqual(await of(second), ["first", "first", "first"]);
  const settings = join(folder, "..", `${Date.now()}.gitconfig`);
  t.after(() => {
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    rmSync(settings, { force: true });
  });
  writeFileSync(settings, "[blame]\n\tignoreRevsFile = .not-here\n");
  process.env.GIT_CONFIG_GLOBAL = settings;
  assert.deepEqual(await of(null), ["first", "second", "first"]);
  const { commits } = await blame(folder, "a.txt", null);
  assert.deepEqual([commits[0]!.author, Number.isNaN(Date.parse(commits[0]!.at))], ["T", false]);
});

test("a stash puts everything aside and brings it back, and leaves a repository inside alone", async (t) => {
  const { folder, write, save } = repo(t);
  save("first", { "a.txt": "a\n" });
  const inner = join(folder, "inner");
  mkdirSync(inner);
  run(inner, "init", "-q");
  writeFileSync(join(inner, "kept.txt"), "kept\n");
  for (const nested of [true, false]) {
    if (!nested) rmSync(inner, { recursive: true });
    await assert.rejects(stash(folder, ""), /nothing to stash/);
    write({ "a.txt": "b\n", "new.txt": "new\n" });
    await stash(folder, "half done");
    assert.deepEqual(await changed(folder), []);
    assert.equal(existsSync(join(inner, "kept.txt")) && existsSync(join(inner, ".git/HEAD")), nested);
    const [item] = await stashes(folder);
    assert.equal(item!.subject, "On main: half done");
    assert.deepEqual((await commitDetail(folder, item!.sha)).files.map((file) => `${file.group} ${file.path}`), ["modified a.txt", "untracked new.txt"]);
    assert.match((await commitDiff(folder, item!.sha, "new.txt", null)).text, /\+new\n$/);
    await applyStash(folder, item!.sha, true);
    assert.deepEqual(await changed(folder), ["modified a.txt", "untracked new.txt"]);
    assert.equal(existsSync(join(inner, "kept.txt")), nested);
    assert.deepEqual(await stashes(folder), []);
    write({ "a.txt": "a\n", "new.txt": null });
  }
});

test("a stash is found by itself, not by its number, and stays when it meets a conflict", async (t) => {
  const { folder, write, save } = repo(t);
  save("first", { "a.txt": "a\n" });
  write({ "a.txt": "one\n" });
  await stash(folder, "one");
  write({ "a.txt": "two\n" });
  await stash(folder, "two");
  const [two, one] = await stashes(folder);
  await dropStash(folder, two!.sha);
  await assert.rejects(dropStash(folder, two!.sha), /no longer there/);
  write({ "a.txt": "in the way\n" });
  await assert.rejects(applyStash(folder, one!.sha, true), /overwritten: a.txt/);
  run(folder, "commit", "-qam", "in the way");
  await assert.rejects(applyStash(folder, one!.sha, true), /came back with conflicts/);
  assert.deepEqual(await changed(folder), ["conflict a.txt"]);
  assert.deepEqual((await stashes(folder)).map((item) => item.sha), [one!.sha]);
});

test("the history and a commit's diff of a file named like a pattern are that file's alone", async (t) => {
  const { folder, save } = repo(t);
  save("first", { "old.tsx": "1\n2\n3\n4\n", "d.tsx": "d\n" });
  const moved = save("move", { "old.tsx": null, "[id].tsx": "1\n2\n3\n4\n5\n", "d.tsx": "dd\n" });
  save("other", { "d.tsx": "ddd\n" });
  assert.deepEqual((await log(folder, "[id].tsx", 0)).commits.map((item) => [item.subject, item.path]), [["move", "[id].tsx"], ["first", "old.tsx"]]);
  assert.deepEqual((await commitDiff(folder, moved, "[id].tsx", "old.tsx")).text.match(/^diff --git .*/gm), ["diff --git a/old.tsx b/[id].tsx"]);
  assert.deepEqual((await blame(folder, "[id].tsx", null)).lines.length, 5);
});

test("a session's work is all since it left its base, committed or not, and nothing the base gained later", async (t) => {
  const { folder, write, save } = repo(t);
  const first = save("first", { "a.txt": "1\n2\n3\n4\n", "gone.txt": "g\n", "sub/s.txt": "s\n", ".gitignore": "skip\n" });
  run(folder, "switch", "-qc", "task");
  save("done", { "b.txt": "b\n", "moved.txt": "1\n2\n3\n4\n", "a.txt": null });
  run(folder, "switch", "-q", "main");
  save("later", { "main.txt": "m\n" });
  run(folder, "switch", "-q", "task");
  write({ "gone.txt": null, "b.txt": "b\nB\n", "new имя.txt": "+++ n\nn\n", "sub/s.txt": "S\n", "e.bin": "\0x", skip: "x" });

  const all = await work(folder, "refs/heads/main");
  assert.equal(all.since, first);
  assert.deepEqual(all.files.map(({ group, path, from, added, removed, binary }) => [group, path, from, added, removed, binary]), [
    ["added", "b.txt", null, 2, 0, false],
    ["untracked", "e.bin", null, 0, 0, true],
    ["deleted", "gone.txt", null, 0, 1, false],
    ["added", "moved.txt", "a.txt", 0, 0, false],
    ["untracked", "new имя.txt", null, 2, 0, false],
    ["modified", "sub/s.txt", null, 1, 1, false],
  ]);
  assert.match(all.files[0]!.text, /\+b\n\+B\n$/);
  assert.match(all.files[4]!.text, /\+\+\+\+ n\n\+n\n$/);

  // With no base only what is not committed is new, and a folder below the top sees its own files.
  assert.deepEqual((await work(folder, null)).files.map((file) => file.path), ["b.txt", "e.bin", "gone.txt", "new имя.txt", "sub/s.txt"]);
  assert.deepEqual((await work(join(folder, "sub"), "refs/heads/main")).files.map((file) => file.path), ["s.txt"]);
  for (const bad of ["main", "--output=x", "refs/heads/a..b", "refs/heads/x --y"]) await assert.rejects(work(folder, bad), /not a branch to compare/);
  await assert.rejects(work(folder, "refs/heads/none"));
});

test("a branch is read between commits, whatever is open in the folder", async (t) => {
  const { folder, write, save } = repo(t);
  save("first", { "a.txt": "1\n2\n", "gone.txt": "g\n" });
  run(folder, "switch", "-qc", "theirs");
  const head = save("done", { "a.txt": "1\nTWO\n", "gone.txt": null, "new.txt": "n\n" });
  run(folder, "switch", "-q", "main");
  const base = save("later", { "main.txt": "m\n" });
  write({ "a.txt": "half done\n", "new.txt": "mine\n" });

  const { files } = await between(folder, base, head);
  assert.deepEqual(files.map(({ group, path, added, removed }) => [group, path, added, removed]), [["modified", "a.txt", 1, 1], ["deleted", "gone.txt", 0, 1], ["added", "new.txt", 1, 0]]);
  assert.match(files[0]!.text, /-2\n\+TWO\n$/);
  assert.match(files[2]!.text, /\+n\n$/);
  assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), "half done\n");
  for (const bad of ["theirs", "--output=x", "HEAD"]) await assert.rejects(between(folder, base, bad), /not a commit/);
});

test("the work in a repository with no commit yet is all its files", async (t) => {
  const { folder, write } = repo(t);
  write({ "a.txt": "a\n", "empty.txt": "" });
  assert.deepEqual((await work(folder, null)).files.map((file) => [file.path, file.added]), [["a.txt", 1], ["empty.txt", 0]]);
});
