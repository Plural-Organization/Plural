// Git for the Changes tab, on real repositories in a throwaway folder.
// Run with `npm test` (Node runs the TypeScript directly).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseDiff } from "../../app/src/lib/diff.ts";
import { branches, commit, createBranch, diff, discardFile, discardHunk, fetchRemote, pull, push, repositories, repositoryFolder, resolveConflict, resolveFile, stage, stageHunk, status, switchBranch, trusted, undoCommit, unstage, unstageHunk, type GitUse } from "../electron/git.ts";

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

test("only a repository inside the folder is worked in", async (t) => {
  const folder = workspace(t);
  const outside = repo(workspace(t), "secret");
  const project = join(folder, "project");
  repo(project, "api");
  mkdirSync(join(project, "plain"));
  repo(folder, "beside");
  symlinkSync(outside, join(project, "link"));
  assert.equal(await repositoryFolder(project, ""), project);
  assert.equal(await repositoryFolder(project, "api"), join(project, "api"));
  for (const path of ["../beside", outside, "link", "plain", "missing", "api/../../beside", "api\0"]) await assert.rejects(repositoryFolder(project, path), Error, path);
});

test("a repository whose config would run a program is refused, and nothing of it runs", async (t) => {
  const folder = workspace(t);
  const mark = join(folder, "ran");
  const program = `touch '${mark}'; cat`;
  const settings: [string, string][] = [["filter.x.clean", program], ["diff.external", program], ["core.pager", program], ["include.path", join(folder, "more")]];
  for (const [key, value] of settings) {
    const full = repo(folder, key);
    run(full, "config", key, value);
    writeFileSync(join(full, ".gitattributes"), "* filter=x\n");
    writeFileSync(join(full, "a.txt"), "two\n");
    await assert.rejects(repositoryFolder(folder, key), new RegExp(`config runs programs \\(${key.replace(".", "\\.")}\\)`, "i"));
  }
  assert.deepEqual((await repositories(folder)).map((item) => item.state), settings.map(() => "unreadable"));
  assert.equal(existsSync(mark), false);
});

test("config that runs a program to reach a remote is refused before it is reached, not for looking", async (t) => {
  const folder = workspace(t);
  const origin = repo(folder, "origin");
  run(folder, "clone", "-q", origin, "copy");
  const copy = join(folder, "copy");
  const mark = join(folder, "ran");
  run(copy, "config", "core.sshCommand", `touch '${mark}'`);
  run(copy, "config", "credential.https://example.com.helper", `!touch '${mark}'`);
  assert.equal(await repositoryFolder(folder, "copy"), copy);
  for (const action of [fetchRemote, pull, push]) await assert.rejects(action(copy), /config runs programs \(core\.sshcommand, credential\.https:\/\/example\.com\.helper\)/);
  // A commit reaches no remote: only a signing program stops it.
  writeFileSync(join(copy, "b.txt"), "b\n");
  assert.match(await commit(copy, "b", true), /^[0-9a-f]+$/);
  run(copy, "config", "gpg.program", `touch '${mark}'`);
  await assert.rejects(commit(copy, "x", true), /config runs programs \(gpg\.program\)/);
  assert.equal(existsSync(mark), false);
});

test("every setting that names a program is refused for the use that would run it, whatever is in its name", async (t) => {
  const folder = workspace(t);
  const full = repo(folder, "api");
  const refused = async (use: GitUse, keys: string[]) => {
    for (const key of keys) {
      run(full, "config", key, "program");
      await assert.rejects(trusted(full, use), /config runs programs/, key);
      run(full, "config", "--unset", key);
    }
    await trusted(full, use);
  };
  await refused("read", ["hook.lint.command", "gc.recentObjectsHook", "lfs.standalonetransferagent", "lfs.https://example.com.standalonetransferagent", "lfs.customtransfer.x.path", "lfs.extension.x.clean", "filter.my own.clean", "merge.a\u2028b.driver"]);
  await refused("commit", ["gpg.ssh.defaultKeyCommand"]);
  const reaches = ["remote.my own.uploadpack", "remote.a\rb.receivepack", "remote.origin.vcs", "core.alternateRefsCommand", "protocol.ext.allow"];
  await refused("remote", [...reaches, "gpg.ssh.defaultKeyCommand"]);
  for (const key of reaches) run(full, "config", key, "program");
  await trusted(full);
});

test("a partial clone reaches its remote as soon as it is read, so a program for that is refused at once", async (t) => {
  const folder = workspace(t);
  const origin = repo(folder, "origin");
  run(origin, "config", "uploadpack.allowFilter", "true");
  run(folder, "clone", "-q", "--no-checkout", "--filter=blob:none", `file://${origin}`, "copy");
  const copy = join(folder, "copy");
  const mark = join(folder, "ran");
  assert.equal(await repositoryFolder(folder, "copy"), copy);
  // Only a commit signs.
  run(copy, "config", "gpg.program", "program");
  await trusted(copy);
  run(copy, "config", "remote.origin.uploadpack", `touch '${mark}'; git-upload-pack`);
  await assert.rejects(repositoryFolder(folder, "copy"), /config runs programs \(remote\.origin\.uploadpack\)/);
  await repositories(folder);
  assert.equal(existsSync(mark), false);
});

test("a repository whose config cannot be read to its end, or that says it is bare, is refused", async (t) => {
  const folder = workspace(t);
  const long = repo(folder, "long");
  writeFileSync(join(long, ".git/config"), `${readFileSync(join(long, ".git/config"), "utf8")}[pad]\n${`\tx = ${"y".repeat(1000)}\n`.repeat(34_000)}[filter "x"]\n\tclean = program\n`);
  await assert.rejects(repositoryFolder(folder, "long"), /could not read this repository's config/);
  const bare = repo(folder, "bare");
  const mark = join(folder, "ran");
  run(folder, "clone", "-q", "--bare", bare, "origin.git");
  run(bare, "remote", "add", "origin", join(folder, "origin.git"));
  run(bare, "config", "remote.origin.uploadpack", `touch '${mark}'`);
  run(bare, "config", "core.bare", "true");
  await assert.rejects(fetchRemote(bare), /work tree/);
  assert.equal(existsSync(mark), false);
});

/** A project with a submodule, and the remotes of both. */
function withSubmodule(t: TestContext): { folder: string; parent: string; library: string } {
  const folder = workspace(t);
  run(folder, "clone", "-q", "--bare", repo(folder, "sources/library"), "library.git");
  const parent = repo(folder, "parent");
  run(parent, "-c", "protocol.file.allow=always", "submodule", "add", "-q", join(folder, "library.git"), "lib");
  run(parent, "commit", "-qm", "with a library");
  run(folder, "clone", "-q", "--bare", parent, "parent.git");
  run(parent, "remote", "add", "origin", join(folder, "parent.git"));
  run(parent, "fetch", "-q");
  run(parent, "branch", "-q", "--set-upstream-to=origin/main");
  return { folder, parent, library: join(parent, "lib") };
}

test("a submodule whose config would run a program is refused with the project it is in", async (t) => {
  const { folder, parent, library } = withSubmodule(t);
  const mark = join(folder, "ran");
  run(library, "config", "filter.x.clean", `touch '${mark}'; cat`);
  writeFileSync(join(library, ".gitattributes"), "* filter=x\n");
  writeFileSync(join(library, "a.txt"), "two\n");
  await assert.rejects(repositoryFolder(parent, ""), /config runs programs \(lib: filter\.x\.clean\)/);
  // The same with its .git a link to the folder instead of a file that names it.
  run(library, "config", "--unset", "core.worktree");
  rmSync(join(library, ".git"));
  symlinkSync("../.git/modules/lib", join(library, ".git"));
  await assert.rejects(repositoryFolder(parent, ""), /lib: filter\.x\.clean/);
  assert.deepEqual((await repositories(parent)).map((item) => item.state), ["unreadable"]);
  assert.equal(existsSync(mark), false);
});

test("fetch, pull and push look at how a submodule reaches its remote, checked out or only kept", async (t) => {
  const { folder, parent, library } = withSubmodule(t);
  await fetchRemote(parent);
  const mark = join(folder, "ran");
  run(library, "config", "remote.origin.uploadpack", `touch '${mark}'`);
  assert.equal(await repositoryFolder(parent, ""), parent);
  for (const action of [fetchRemote, pull, push]) await assert.rejects(action(parent), /config runs programs \(lib: remote\.origin\.uploadpack\)/);
  // Out of the index and off the disk, its git folder is still there for a newer commit that names it.
  run(parent, "rm", "-q", "lib");
  run(parent, "commit", "-qm", "without it");
  await assert.rejects(fetchRemote(parent), /lib: remote\.origin\.uploadpack/);
  // A name can put the folder inside another one's.
  run(parent, "config", "--file", ".git/modules/lib/config", "--unset", "remote.origin.uploadpack");
  await fetchRemote(parent);
  run(folder, "clone", "-q", "--bare", join(folder, "library.git"), join(parent, ".git/modules/lib/deep/er"));
  run(parent, "config", "--file", ".git/modules/lib/deep/er/config", "core.sshCommand", "program");
  await assert.rejects(fetchRemote(parent), /lib\/deep\/er: core\.sshcommand/);
  assert.equal(existsSync(mark), false);
});

test("a submodule is looked at whatever its files or its settings are called", async (t) => {
  // A setting that reads like git's own word for "no repository" does not make it none.
  const holder = repo(workspace(t), "holder");
  const inner = repo(holder, "inner");
  run(holder, "add", "inner");
  run(inner, "config", "core.worktree", "not a git repository");
  await assert.rejects(repositoryFolder(holder, ""), /cannot chdir/);
  // Where the disk takes no notice of case, git finds a folder's files under any.
  const { folder, parent } = withSubmodule(t);
  if (!existsSync(join(folder, "PARENT"))) return;
  run(parent, "rm", "-q", "-f", "lib");
  const kept = join(parent, ".git/modules/lib");
  run(parent, "config", "--file", join(kept, "config"), "core.sshCommand", "program");
  renameSync(join(kept, "HEAD"), join(kept, "head"));
  await assert.rejects(fetchRemote(parent), /lib: core\.sshcommand/);
});

test("switching to a branch looks at the submodules it may bring back", async (t) => {
  const { folder, parent } = withSubmodule(t);
  run(parent, "switch", "-qc", "without");
  run(parent, "rm", "-q", "lib");
  run(parent, "commit", "-qm", "without it");
  run(parent, "config", "submodule.recurse", "true");
  const mark = join(folder, "ran");
  run(parent, "config", "--file", ".git/modules/lib/config", "filter.x.smudge", `touch '${mark}'; cat`);
  writeFileSync(join(parent, ".git/modules/lib/info/attributes"), "* filter=x\n");
  await assert.rejects(switchBranch(parent, "refs/heads/main"), /lib: filter\.x\.smudge/);
  assert.equal(existsSync(mark), false);
  run(parent, "config", "--file", ".git/modules/lib/config", "--remove-section", "filter.x");
  await switchBranch(parent, "refs/heads/main");
  assert.equal(readFileSync(join(parent, "lib/a.txt"), "utf8"), "one\n");
});

test("a project with ordinary submodules stays readable: one in another, one in a worktree, one that is broken", async (t) => {
  const { folder, parent, library } = withSubmodule(t);
  run(library, "-c", "protocol.file.allow=always", "submodule", "add", "-q", join(folder, "library.git"), "deep");
  run(library, "commit", "-qm", "deeper");
  assert.equal(await repositoryFolder(parent, ""), parent);
  run(parent, "worktree", "add", "-q", join(folder, "tree"));
  run(join(folder, "tree"), "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
  assert.equal(await repositoryFolder(folder, "tree"), join(folder, "tree"));
  writeFileSync(join(library, ".git"), "gitdir: /moved/away\n");
  assert.equal(await repositoryFolder(parent, ""), parent);
});

test("git-lfs as its installer writes it is not a program the config names; anything else under filter.lfs is", async (t) => {
  const folder = workspace(t);
  const full = repo(folder, "lfs");
  for (const [key, value] of [["filter.lfs.clean", "git-lfs clean -- %f"], ["filter.lfs.smudge", "git-lfs smudge -- %f"], ["filter.lfs.process", "git-lfs filter-process"], ["filter.lfs.required", "true"]]) run(full, "config", key!, value!);
  assert.equal(await repositoryFolder(folder, "lfs"), full);
  run(full, "config", "filter.lfs.process", "git-lfs filter-process; touch x");
  await assert.rejects(repositoryFolder(folder, "lfs"), /config runs programs \(filter\.lfs\.process\)/);
});

test("a .git file that points to a git folder elsewhere is refused; a submodule and a worktree are not", async (t) => {
  const folder = workspace(t);
  const elsewhere = repo(workspace(t), "elsewhere");
  mkdirSync(join(folder, "fake"));
  writeFileSync(join(folder, "fake", ".git"), `gitdir: ${join(elsewhere, ".git")}\n`);
  await assert.rejects(repositoryFolder(folder, "fake"), /points to a git folder elsewhere/);
  assert.deepEqual((await repositories(folder)).map((item) => [item.path, item.state]), [["fake", "unreadable"]]);
  const parent = repo(folder, "parent");
  const library = repo(workspace(t), "library");
  execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "lib"], { cwd: parent, stdio: "pipe" });
  assert.equal(await repositoryFolder(folder, "parent/lib"), join(parent, "lib"));
  run(parent, "worktree", "add", "-q", "-b", "side", join(folder, "side"));
  assert.equal(await repositoryFolder(folder, "side"), join(folder, "side"));
  // A bare repository's worktrees, one registered by a relative path.
  run(folder, "clone", "-q", "--bare", parent, "project.git");
  run(join(folder, "project.git"), "worktree", "add", "-q", join(folder, "tree"));
  assert.equal(await repositoryFolder(folder, "tree"), join(folder, "tree"));
  writeFileSync(join(folder, "project.git", "worktrees", "tree", "gitdir"), "../../../tree/.git\n");
  assert.equal(await repositoryFolder(folder, "tree"), join(folder, "tree"));
  // An entry that belongs to another folder does not make this one a worktree.
  mkdirSync(join(folder, "stray"));
  writeFileSync(join(folder, "stray", ".git"), `gitdir: ${join(folder, "project.git", "worktrees", "tree")}\n`);
  await assert.rejects(repositoryFolder(folder, "stray"), /points to a git folder elsewhere/);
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

const state = async (folder: string) => {
  const now = await status(folder);
  assert.ok(now.repo);
  return now;
};

/** Two branches that changed the same lines of a.txt, stopped in the middle of their merge. */
function merging(t: TestContext, base: string, ours: string, theirs: string, ...settings: string[]): string {
  const folder = repo(workspace(t), "");
  const save = (content: string, message: string) => {
    writeFileSync(join(folder, "a.txt"), content, "latin1");
    run(folder, "commit", "-qam", message);
  };
  save(base, "base");
  run(folder, "switch", "-qc", "side");
  save(theirs, "theirs");
  run(folder, "switch", "-q", "main");
  save(ours, "ours");
  assert.throws(() => run(folder, ...settings, "merge", "side"));
  return folder;
}

test("a conflict is resolved to either side or both, and the last one in a file stages it", async (t) => {
  const lines = (...changes: [number, string][]) => {
    const all = numbered(20);
    for (const [at, line] of changes) all[at] = line;
    return all;
  };
  for (const style of ["merge", "diff3", "zdiff3"]) {
    for (const [take, want] of [["ours", ["mine"]], ["theirs", ["yours"]], ["both", ["mine", "yours"]]] as const) {
      const folder = merging(t, text(lines()), text(lines([2, "mine"], [15, "my end"])), text(lines([2, "yours"], [15, "your end"])), "-c", `merge.conflictStyle=${style}`);
      const { unmerged } = await diff(folder, "a.txt");
      assert.equal(unmerged?.conflicts.length, 2);
      const [first, second] = unmerged.conflicts;
      assert.deepEqual([first!.ours, first!.theirs, first!.base !== null], ["HEAD", "side", style !== "merge"]);
      // Neither staging nor committing everything may take the markers for a resolved file.
      await assert.rejects(stage(folder, ["a.txt"]), /resolve the conflicts first: a.txt/);
      await assert.rejects(commit(folder, "all of it", true), /resolve the conflicts first/);
      await assert.rejects(resolveConflict(folder, "a.txt", 1, first!.text, take), /no longer there/);
      await resolveConflict(folder, "a.txt", 0, first!.text, take);
      assert.equal((await state(folder)).files[0]?.group, "conflict");
      await resolveConflict(folder, "a.txt", 0, second!.text, "ours");
      const result = lines([15, "my end"]);
      result.splice(2, 1, ...want);
      assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), text(result));
      const after = await state(folder);
      assert.deepEqual([after.files.some((file) => file.group === "conflict"), after.operation?.kind], [false, "merge"]);
      assert.match(after.operation!.message, /^Merge branch 'side'/);
      await commit(folder, after.operation!.message, false);
      assert.equal(run(folder, "log", "-1", "--format=%P").split(" ").length, 2);
      assert.equal((await state(folder)).operation, null);
    }
  }
});

test("resolving keeps line ends, other encodings and a missing last newline as they are", async (t) => {
  const folder = merging(t, "a\r\nb\r\n\xe9", "a\r\nB\r\n\xe9", "a\r\nbb\r\n\xe9");
  const [conflict] = (await diff(folder, "a.txt")).unmerged!.conflicts;
  await resolveConflict(folder, "a.txt", 0, conflict!.text, "theirs");
  assert.equal(readFileSync(join(folder, "a.txt"), "latin1"), "a\r\nbb\r\n\xe9");
});

test("a conflicted file is not written through a link", async (t) => {
  const folder = merging(t, "a\n", "b\n", "c\n");
  const outside = join(workspace(t), "secret.txt");
  const content = readFileSync(join(folder, "a.txt"), "utf8");
  const [conflict] = (await diff(folder, "a.txt")).unmerged!.conflicts;
  writeFileSync(outside, content);
  rmSync(join(folder, "a.txt"));
  symlinkSync(outside, join(folder, "a.txt"));
  await assert.rejects(resolveConflict(folder, "a.txt", 0, conflict!.text, "ours"), /no longer there/);
  assert.equal(readFileSync(outside, "utf8"), content);
});

test("a file one side deleted is kept or deleted whole", async (t) => {
  for (const take of ["ours", "theirs"] as const) {
    const folder = repo(workspace(t), "");
    run(folder, "switch", "-qc", "side");
    run(folder, "rm", "-q", "a.txt");
    run(folder, "commit", "-qm", "gone");
    run(folder, "switch", "-q", "main");
    writeFileSync(join(folder, "a.txt"), "edited\n");
    run(folder, "commit", "-qam", "edited");
    assert.throws(() => run(folder, "merge", "side"));
    assert.deepEqual((await diff(folder, "a.txt")).unmerged, { ours: true, theirs: false, conflicts: [] });
    await resolveFile(folder, "a.txt", take);
    assert.equal(existsSync(join(folder, "a.txt")), take === "ours");
    assert.equal(run(folder, "ls-files", "--unmerged"), "");
  }
});

test("a commit in the middle of a rebase is refused", async (t) => {
  const folder = merging(t, "a\n", "b\n", "c\n");
  run(folder, "merge", "--abort");
  assert.throws(() => run(folder, "rebase", "side"));
  assert.equal((await state(folder)).operation?.kind, "rebase");
  await assert.rejects(commit(folder, "x", true), /a rebase is under way/);
});

test("the last commit is taken back with its message, unless others may have it", async (t) => {
  const folder = repo(workspace(t), "");
  const first = (await state(folder)).last!;
  assert.equal(first.undo, false);
  await assert.rejects(undoCommit(folder, first.sha), /the first commit/);
  writeFileSync(join(folder, "a.txt"), "two\n");
  await commit(folder, "second\n\nwith a body", true);
  const { last } = await state(folder);
  assert.deepEqual([last!.subject, last!.undo], ["second", true]);
  await assert.rejects(undoCommit(folder, first.sha), /no longer the last commit/);
  writeFileSync(join(folder, "a.txt"), "three\n");
  assert.equal(await undoCommit(folder, last!.sha), "second\n\nwith a body");
  assert.equal(run(folder, "show", ":a.txt"), "two");
  assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), "three\n");
  assert.equal(run(folder, "rev-parse", "HEAD"), first.sha);
  // A merge has two commits to go back to.
  await commit(folder, "again", true);
  run(folder, "switch", "-qc", "side", "HEAD~");
  run(folder, "commit", "-q", "--allow-empty", "-m", "side");
  run(folder, "merge", "-q", "--no-ff", "-m", "merged", "main");
  const merged = (await state(folder)).last!;
  assert.equal(merged.undo, false);
  await assert.rejects(undoCommit(folder, merged.sha), /is a merge/);
});

test("a push goes to the branch's own name, follows it, and never overwrites the remote", async (t) => {
  const folder = workspace(t);
  const remote = join(folder, "remote.git");
  run(folder, "init", "-q", "--bare", "-b", "main", remote);
  const mine = repo(folder, "mine");
  await assert.rejects(push(mine), /no remote/);
  assert.equal((await state(mine)).remote, false);
  run(mine, "remote", "add", "origin", remote);
  await push(mine);
  const pushed = await state(mine);
  assert.deepEqual([pushed.upstream, pushed.ahead, pushed.remote, pushed.last!.undo], ["origin/main", 0, true, false]);
  await assert.rejects(undoCommit(mine, pushed.last!.sha), /the first commit|already on the remote/);
  // A branch that follows origin/main must not land in it.
  run(mine, "switch", "-q", "-c", "feature", "--track", "origin/main");
  run(mine, "commit", "-q", "--allow-empty", "-m", "work");
  const main = run(remote, "rev-parse", "main");
  await push(mine);
  assert.equal(run(remote, "rev-parse", "main"), main);
  assert.equal(run(remote, "rev-parse", "feature"), run(mine, "rev-parse", "HEAD"));
  assert.equal((await state(mine)).upstream, "origin/feature");
  await assert.rejects(undoCommit(mine, run(mine, "rev-parse", "HEAD")), /already on the remote/);
  // Someone else was first.
  run(folder, "clone", "-q", "-b", "feature", remote, "theirs");
  const theirs = join(folder, "theirs");
  run(theirs, "commit", "-q", "--allow-empty", "-m", "theirs");
  run(theirs, "push", "-q");
  const ahead = run(remote, "rev-parse", "feature");
  run(mine, "commit", "-q", "--allow-empty", "-m", "more");
  await assert.rejects(push(mine), /pull first/);
  assert.equal(run(remote, "rev-parse", "feature"), ahead);
  run(mine, "switch", "-q", "--detach");
  await assert.rejects(push(mine), /switch to a branch first/);
});

test("discarding a file in a folder below the repository's top puts it back, and does not delete it", async (t) => {
  const folder = repo(workspace(t), "");
  const sub = join(folder, "sub");
  mkdirSync(sub);
  writeFileSync(join(sub, "only-here.txt"), "kept\n");
  run(folder, "add", "-A");
  run(folder, "commit", "-qm", "sub");
  writeFileSync(join(sub, "only-here.txt"), "edited\n");
  await discardFile(sub, "only-here.txt");
  assert.equal(readFileSync(join(sub, "only-here.txt"), "utf8"), "kept\n");
});

test("a file with one conflict marker left in it is not staged", async (t) => {
  const folder = merging(t, "a\n", "b\n", "c\n");
  const file = join(folder, "a.txt");
  writeFileSync(file, readFileSync(file, "utf8").replace(/^>{7}.*\n/m, ""));
  await assert.rejects(stage(folder, ["a.txt"]), /resolve the conflicts first/);
  await assert.rejects(commit(folder, "x", true), /resolve the conflicts first/);
  writeFileSync(file, "Title\n=======\n");
  await stage(folder, ["a.txt"]);
});

test("a file named like a pattern stands for itself, not for the files the pattern would match", async (t) => {
  // At the top and in a folder of the repository, where git names paths from elsewhere.
  for (const below of ["", "app/[lang]"]) {
    const top = repo(workspace(t), "web");
    const full = join(top, below);
    mkdirSync(full, { recursive: true });
    const names = ["[id].tsx", "d.tsx", "i.tsx"];
    const write = (text: string) => names.forEach((name) => writeFileSync(join(full, name), text));
    const states = async () => {
      const now = await status(full);
      return now.repo && Object.fromEntries(now.files.map((file) => [file.path, file.group === "untracked" ? "new" : `${file.staged ? "staged" : ""}${file.unstaged ? "unstaged" : ""}`]));
    };
    write("one\n");
    // New ones: staging takes one, and discarding it leaves the others in the index.
    await stage(full, ["[id].tsx"]);
    assert.deepEqual(await states(), { "[id].tsx": "staged", "d.tsx": "new", "i.tsx": "new" });
    await stage(full, ["d.tsx", "i.tsx"]);
    await discardFile(full, "[id].tsx");
    assert.deepEqual(await states(), { "d.tsx": "staged", "i.tsx": "staged" });
    write("one\n");
    await commit(full, "pages", true);
    write("two\n");
    await stage(full, names);
    await unstage(full, ["[id].tsx"]);
    assert.deepEqual(await states(), { "[id].tsx": "unstaged", "d.tsx": "staged", "i.tsx": "staged" });
    const shown = await diff(full, "[id].tsx");
    assert.equal(shown.text.match(/^diff --git /gm)?.length, 1);
    assert.deepEqual(shown.staged, ["none"]);
    await discardFile(full, "[id].tsx");
    assert.deepEqual(names.map((name) => readFileSync(join(full, name), "utf8")), ["one\n", "two\n", "two\n"]);
  }
});

test("a conflict in a file named like a pattern is settled in that file alone", async (t) => {
  const full = repo(workspace(t), "web");
  const names = ["[id].tsx", "d.tsx"];
  const save = (text: string) => {
    names.forEach((name) => writeFileSync(join(full, name), text));
    run(full, "add", ".");
    run(full, "commit", "-qm", text.trim());
  };
  save("base\n");
  run(full, "switch", "-qc", "other");
  save("theirs\n");
  run(full, "switch", "-q", "main");
  save("ours\n");
  assert.throws(() => run(full, "merge", "other"));
  await resolveFile(full, "[id].tsx", "theirs");
  assert.equal(readFileSync(join(full, "[id].tsx"), "utf8"), "theirs\n");
  assert.match(readFileSync(join(full, "d.tsx"), "utf8"), /^<{7}/);
  const now = await status(full);
  assert.deepEqual(now.repo && now.files.map((file) => [file.path, file.group]), [["d.tsx", "conflict"], ["[id].tsx", "modified"]]);
});
